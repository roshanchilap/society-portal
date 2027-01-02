import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { complaints, payments } from "../db/schema";
import { writeAuditLog } from "../lib/audit";
import { newId } from "../lib/ids";
import { requireAuth } from "../middleware/auth";
import { COMMITTEE_ROLES, type AppVariables, type Env } from "../types";

const MAX_BYTES = 2 * 1024 * 1024; // 2 MB hard cap
const ALLOWED_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
const ALLOWED_FOLDERS = new Set([
  "complaints",
  "notices",
  "payments",
  "avatars",
  "expenses",
  "vendors",
  "letterhead",
  "seal",
  "signatures",
]);

export const fileRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

fileRoutes.use("*", requireAuth);

fileRoutes.post("/upload", async (c) => {
  if (!c.env.BUCKET) {
    return c.json({ error: "CONFIG_ERROR", message: "R2 storage is not configured" }, 500);
  }

  const auth = c.get("auth");
  const form = await c.req.formData();
  const file = form.get("file");
  const folder = String(form.get("folder") || "complaints");

  if (!ALLOWED_FOLDERS.has(folder)) {
    return c.json({ error: "BAD_REQUEST", message: "Invalid folder" }, 400);
  }
  if ((folder === "expenses" || folder === "vendors") && !COMMITTEE_ROLES.includes(auth.role)) {
    return c.json({ error: "FORBIDDEN", message: "Only committee members can upload expense/vendor files" }, 403);
  }
  if (folder === "notices" && auth.role !== "chairman" && auth.role !== "secretary") {
    return c.json({ error: "FORBIDDEN", message: "Only Chairman or Secretary can upload notice files" }, 403);
  }
  if (folder === "seal" && auth.role !== "chairman") {
    return c.json({ error: "FORBIDDEN", message: "Only Chairman can upload or replace the society seal" }, 403);
  }
  if (folder === "letterhead" && auth.role !== "chairman" && auth.role !== "secretary") {
    return c.json({ error: "FORBIDDEN", message: "Only Chairman or Secretary can upload letterhead images" }, 403);
  }
  if (folder === "signatures" && !COMMITTEE_ROLES.includes(auth.role)) {
    return c.json({ error: "FORBIDDEN", message: "Only office bearers can upload signature images" }, 403);
  }
  if (folder === "payments" && auth.role === "tenant") {
    return c.json({ error: "FORBIDDEN", message: "Tenants cannot upload payment proofs" }, 403);
  }
  if (!(file instanceof File)) {
    return c.json({ error: "BAD_REQUEST", message: "Missing file" }, 400);
  }

  const ext = ALLOWED_TYPES[file.type];
  if (!ext) {
    return c.json({ error: "BAD_REQUEST", message: "Only JPEG, PNG, and WebP images are allowed" }, 400);
  }
  if (file.size > MAX_BYTES) {
    return c.json({ error: "PAYLOAD_TOO_LARGE", message: "Image exceeds 2 MB limit" }, 413);
  }

  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPng =
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a;
  const isWebp =
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50;
  if ((ext === "jpg" && !isJpeg) || (ext === "png" && !isPng) || (ext === "webp" && !isWebp)) {
    return c.json({ error: "BAD_REQUEST", message: "File content does not match declared image type" }, 400);
  }

  const key = `societies/${auth.societyId}/${folder}/${newId()}.${ext}`;
  await c.env.BUCKET.put(key, buf, {
    httpMetadata: { contentType: file.type },
    customMetadata: {
      societyId: auth.societyId,
      userId: auth.sub,
      uploaderRole: auth.role,
      flatId: auth.flatId || "",
    },
  });

  if (folder === "seal" || folder === "signatures" || folder === "letterhead") {
    const db = drizzle(c.env.DB);
    await writeAuditLog(db, {
      societyId: auth.societyId,
      userId: auth.sub,
      action: "document.asset_upload",
      entity: "letterhead_asset",
      entityId: key,
      diff: { actorRole: auth.role, note: folder },
    });
  }

  return c.json({ key }, 201);
});

fileRoutes.get("/view/*", async (c) => {
  if (!c.env.BUCKET) {
    return c.json({ error: "CONFIG_ERROR", message: "R2 storage is not configured" }, 500);
  }

  const auth = c.get("auth");
  const key = c.req.path.replace(/^\/api\/files\/view\//, "");

  // Enforce strict per-society prefix isolation
  if (!key.startsWith(`societies/${auth.societyId}/`)) {
    return c.json({ error: "NOT_FOUND", message: "File not found" }, 404);
  }

  // Per-resource authorization within the society
  const folder = key.split("/")[2];
  // Raw official letters must NEVER be served via /api/files/view/* (even for committee);
  // use /api/documents/:id/download which enforces cancelled-letter & ownership rules.
  if (folder === "letters") {
    return c.json({ error: "FORBIDDEN", message: "Use /api/documents/:id/download to access issued letters" }, 403);
  }
  const isCommittee = COMMITTEE_ROLES.includes(auth.role);
  if (!isCommittee) {
    if (folder === "expenses" || folder === "vendors" || folder === "seal" || folder === "signatures") {
      return c.json({ error: "FORBIDDEN", message: "Insufficient permissions" }, 403);
    }
    if (folder === "complaints") {
      const db = drizzle(c.env.DB);
      const [comp] = await db
        .select({ flatId: complaints.flatId })
        .from(complaints)
        .where(and(eq(complaints.societyId, auth.societyId), eq(complaints.photoKey, key)))
        .limit(1);
      if (!comp || !auth.flatId || comp.flatId !== auth.flatId) {
        return c.json({ error: "FORBIDDEN", message: "Insufficient permissions" }, 403);
      }
    }
    if (folder === "payments") {
      const db = drizzle(c.env.DB);
      const [pay] = await db
        .select({ flatId: payments.flatId })
        .from(payments)
        .where(and(eq(payments.societyId, auth.societyId), eq(payments.proofKey, key)))
        .limit(1);
      if (!pay || !auth.flatId || pay.flatId !== auth.flatId) {
        return c.json({ error: "FORBIDDEN", message: "Insufficient permissions" }, 403);
      }
    }
  }

  const obj = await c.env.BUCKET.get(key);
  if (!obj) {
    return c.json({ error: "NOT_FOUND", message: "File not found" }, 404);
  }

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("Cache-Control", "private, max-age=3600");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Content-Security-Policy", "sandbox");
  return new Response(obj.body, { headers });
});
