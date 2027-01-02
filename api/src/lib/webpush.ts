import { and, eq, gte, inArray, isNull, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { pushSubscriptions, societyMembers, users } from "../db/schema";
import { COMMITTEE_ROLES, type Env } from "../types";

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

function b64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64UrlDecode(str: string): Uint8Array {
  const norm = str.replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 === 0 ? "" : "=".repeat(4 - (norm.length % 4));
  const bin = atob(norm + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((acc, a) => acc + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const ab = new ArrayBuffer(u8.byteLength);
  new Uint8Array(ab).set(u8);
  return ab;
}

async function hkdfDerive(
  ikmBytes: Uint8Array,
  saltBytes: Uint8Array,
  infoBytes: Uint8Array,
  lengthBytes: number,
): Promise<Uint8Array> {
  const ikmKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(ikmBytes),
    { name: "HKDF" },
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toArrayBuffer(saltBytes),
      info: toArrayBuffer(infoBytes),
    },
    ikmKey,
    lengthBytes * 8,
  );
  return new Uint8Array(bits);
}

async function createVapidAuthHeader(
  endpoint: string,
  vapidPublicKey: string,
  vapidPrivateKey: string,
  subject: string,
): Promise<string> {
  const pubRaw = b64UrlDecode(vapidPublicKey);
  if (pubRaw.length !== 65 || pubRaw[0] !== 0x04) {
    throw new Error("Invalid VAPID_PUBLIC_KEY format (expected 65-byte uncompressed P-256)");
  }
  const x = b64UrlEncode(pubRaw.slice(1, 33));
  const y = b64UrlEncode(pubRaw.slice(33, 65));

  const signingKey = await crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      x,
      y,
      d: vapidPrivateKey,
      ext: true,
    },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );

  const enc = new TextEncoder();
  const headerB64 = b64UrlEncode(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const audience = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const payloadB64 = b64UrlEncode(
    enc.encode(JSON.stringify({ aud: audience, exp, sub: subject })),
  );
  const signingInput = `${headerB64}.${payloadB64}`;

  const sigBuf = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    signingKey,
    enc.encode(signingInput),
  );
  const sigB64 = b64UrlEncode(new Uint8Array(sigBuf));
  return `vapid t=${signingInput}.${sigB64}, k=${vapidPublicKey}`;
}

async function encryptWebPushPayload(
  plaintext: string,
  p256dhB64: string,
  authB64: string,
): Promise<Uint8Array> {
  const uaPublicBytes = b64UrlDecode(p256dhB64);
  const authSecret = b64UrlDecode(authB64);

  const uaPublicKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(uaPublicBytes),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );

  const asKeyPair = (await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  )) as CryptoKeyPair;

  const asPublicBytes = new Uint8Array(
    await crypto.subtle.exportKey("raw", asKeyPair.publicKey),
  );
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: uaPublicKey },
      asKeyPair.privateKey,
      256,
    ),
  );

  const enc = new TextEncoder();
  const webPushInfo = concatBytes(
    enc.encode("WebPush: info\0"),
    uaPublicBytes,
    asPublicBytes,
  );
  const ikm = await hkdfDerive(sharedSecret, authSecret, webPushInfo, 32);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cekBytes = await hkdfDerive(
    ikm,
    salt,
    enc.encode("Content-Encoding: aes128gcm\0"),
    16,
  );
  const nonceBytes = await hkdfDerive(
    ikm,
    salt,
    enc.encode("Content-Encoding: nonce\0"),
    12,
  );

  const aesKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(cekBytes),
    { name: "AES-GCM" },
    false,
    ["encrypt"],
  );

  const paddedPlaintext = concatBytes(enc.encode(plaintext), new Uint8Array([0x02]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(nonceBytes) },
      aesKey,
      toArrayBuffer(paddedPlaintext),
    ),
  );

  // RFC 8291 header: salt (16) + rs (4, 4096 BE) + idlen (1, 65) + asPublic (65)
  const rsHeader = new Uint8Array([0x00, 0x00, 0x10, 0x00, asPublicBytes.length]);
  return concatBytes(salt, rsHeader, asPublicBytes, ciphertext);
}

async function sendSinglePush(
  env: Env,
  sub: { id: string; endpoint: string; p256dh: string; auth: string },
  payload: PushPayload,
): Promise<{ ok: boolean; gone?: boolean }> {
  const pub = env.VAPID_PUBLIC_KEY;
  const priv = env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) return { ok: false };

  const subject = env.VAPID_SUBJECT || "mailto:admin@srtechservices.com";
  const authHeader = await createVapidAuthHeader(sub.endpoint, pub, priv, subject);
  const bodyBytes = await encryptWebPushPayload(
    JSON.stringify(payload),
    sub.p256dh,
    sub.auth,
  );

  const res = await fetch(sub.endpoint, {
    method: "POST",
    headers: {
      Authorization: authHeader,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: "86400",
    },
    body: toArrayBuffer(bodyBytes),
  });

  if (res.status === 404 || res.status === 410) {
    return { ok: false, gone: true };
  }
  return { ok: res.ok };
}

export async function sendPushToUsers(
  env: Env,
  societyId: string,
  userIds: string[],
  payload: PushPayload,
): Promise<{ sent: number; removed: number }> {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || userIds.length === 0) {
    return { sent: 0, removed: 0 };
  }

  const db = drizzle(env.DB);
  const now = new Date().toISOString();
  const activeMembers = await db
    .select({ userId: societyMembers.userId })
    .from(societyMembers)
    .innerJoin(users, eq(societyMembers.userId, users.id))
    .where(
      and(
        eq(societyMembers.societyId, societyId),
        inArray(societyMembers.userId, [...new Set(userIds)]),
        eq(users.status, "active"),
        or(isNull(societyMembers.validTo), gte(societyMembers.validTo, now)),
      ),
    );
  const allowedIds = Array.from(new Set(activeMembers.map((m) => m.userId)));
  if (allowedIds.length === 0) {
    return { sent: 0, removed: 0 };
  }

  const subs = await db
    .select({
      id: pushSubscriptions.id,
      endpoint: pushSubscriptions.endpoint,
      p256dh: pushSubscriptions.p256dh,
      auth: pushSubscriptions.auth,
    })
    .from(pushSubscriptions)
    .where(
      and(
        eq(pushSubscriptions.societyId, societyId),
        inArray(pushSubscriptions.userId, allowedIds),
      ),
    );

  let sent = 0;
  const goneIds: string[] = [];

  await Promise.all(
    subs.map(async (sub) => {
      try {
        const res = await sendSinglePush(env, sub, payload);
        if (res.ok) sent++;
        else if (res.gone) goneIds.push(sub.id);
      } catch {
        // Never fail business requests on push delivery errors
      }
    }),
  );

  if (goneIds.length > 0) {
    await db.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, goneIds));
  }

  return { sent, removed: goneIds.length };
}

export async function sendPushToSociety(
  env: Env,
  societyId: string,
  payload: PushPayload,
  excludeUserId?: string,
): Promise<{ sent: number; removed: number }> {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) {
    return { sent: 0, removed: 0 };
  }

  const db = drizzle(env.DB);
  const now = new Date().toISOString();
  const activeMembers = await db
    .select({ userId: societyMembers.userId })
    .from(societyMembers)
    .innerJoin(users, eq(societyMembers.userId, users.id))
    .where(
      and(
        eq(societyMembers.societyId, societyId),
        eq(users.status, "active"),
        or(isNull(societyMembers.validTo), gte(societyMembers.validTo, now)),
      ),
    );
  const userIds = Array.from(new Set(activeMembers.map((m) => m.userId))).filter(
    (id) => id !== excludeUserId,
  );
  return sendPushToUsers(env, societyId, userIds, payload);
}

export async function sendPushToCommittee(
  env: Env,
  societyId: string,
  payload: PushPayload,
  excludeUserId?: string,
): Promise<{ sent: number; removed: number }> {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) {
    return { sent: 0, removed: 0 };
  }

  const db = drizzle(env.DB);
  const now = new Date().toISOString();
  const committeeMembers = await db
    .select({ userId: societyMembers.userId })
    .from(societyMembers)
    .innerJoin(users, eq(societyMembers.userId, users.id))
    .where(
      and(
        eq(societyMembers.societyId, societyId),
        inArray(societyMembers.role, [...COMMITTEE_ROLES]),
        eq(users.status, "active"),
        or(isNull(societyMembers.validTo), gte(societyMembers.validTo, now)),
      ),
    );

  const userIds = Array.from(new Set(committeeMembers.map((m) => m.userId))).filter(
    (id) => id !== excludeUserId,
  );

  return sendPushToUsers(env, societyId, userIds, payload);
}
