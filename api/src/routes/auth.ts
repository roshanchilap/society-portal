import { and, desc, eq, gt, gte, inArray, isNull, notInArray, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import {
  flats,
  invites,
  loginAttempts,
  ownershipHistory,
  societies,
  societyMembers,
  users,
} from "../db/schema";
import { writeAuditLog } from "../lib/audit";
import { parseBankDetails } from "../lib/billing";
import { hashPassword, sha256Hex, signJwt, verifyPassword } from "../lib/crypto";
import { newId, nowIso } from "../lib/ids";
import { INVALID_MOBILE_MSG, normalizeIndianMobile } from "../lib/phone";
import { generateTotpSecret, verifyTotp } from "../lib/totp";
import { sendPushToUsers } from "../lib/webpush";
import { requireAuth } from "../middleware/auth";
import type { AppVariables, Env, Role } from "../types";

export const authRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

async function checkLoginLockout(db: ReturnType<typeof drizzle>, key: string): Promise<boolean> {
  const [row] = await db.select().from(loginAttempts).where(eq(loginAttempts.key, key)).limit(1);
  if (!row || !row.lockedUntil) return false;
  if (row.lockedUntil > nowIso()) return true;
  await db.delete(loginAttempts).where(eq(loginAttempts.key, key));
  return false;
}

async function recordFailedLogin(db: ReturnType<typeof drizzle>, key: string) {
  const [row] = await db.select().from(loginAttempts).where(eq(loginAttempts.key, key)).limit(1);
  const next = (row?.attempts ?? 0) + 1;
  const now = nowIso();
  const lockedUntil =
    next >= MAX_LOGIN_ATTEMPTS ? new Date(Date.now() + LOCKOUT_MS).toISOString() : null;
  await db
    .insert(loginAttempts)
    .values({ key, attempts: next, lockedUntil, updatedAt: now })
    .onConflictDoUpdate({
      target: loginAttempts.key,
      set: { attempts: next, lockedUntil, updatedAt: now },
    });
}

async function clearFailedLogin(db: ReturnType<typeof drizzle>, key: string) {
  await db.delete(loginAttempts).where(eq(loginAttempts.key, key));
}

async function verifyTotpOrBackup(
  db: ReturnType<typeof drizzle>,
  user: { id: string; totpSecret: string | null; totpBackupCodesJson: string | null },
  code: string,
): Promise<boolean> {
  if (!user.totpSecret) return true;
  if (await verifyTotp(user.totpSecret, code)) return true;

  if (user.totpBackupCodesJson) {
    const clean = code.trim().toUpperCase();
    const codeHash = await sha256Hex(clean);
    const hashes = JSON.parse(user.totpBackupCodesJson) as string[];
    const idx = hashes.indexOf(codeHash);
    if (idx !== -1) {
      hashes.splice(idx, 1);
      await db
        .update(users)
        .set({ totpBackupCodesJson: JSON.stringify(hashes) })
        .where(eq(users.id, user.id));
      return true;
    }
  }
  return false;
}

authRoutes.post("/login", async (c) => {
  const body = await c.req.json<{
    societySlug?: string;
    mobile?: string;
    password?: string;
    totpCode?: string;
  }>();

  const societySlug = body.societySlug?.trim().toLowerCase();
  const mobile = normalizeIndianMobile(body.mobile);
  const password = body.password;

  if (!societySlug || !password) {
    return c.json({ error: "BAD_REQUEST", message: "societySlug, mobile and password are required" }, 400);
  }
  if (!mobile) {
    return c.json({ error: "BAD_REQUEST", message: INVALID_MOBILE_MSG }, 400);
  }

  const db = drizzle(c.env.DB);
  const clientIp =
    c.req.header("cf-connecting-ip") ||
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ||
    "local";
  const lockKey = `${societySlug}:${mobile}:${clientIp}`;
  if (await checkLoginLockout(db, lockKey)) {
    return c.json(
      {
        error: "TOO_MANY_REQUESTS",
        message: "Too many failed login attempts. Please try again in 15 minutes.",
      },
      429,
    );
  }

  // Platform Superadmin login via societySlug === "superadmin"
  if (societySlug === "superadmin") {
    const [user] = await db.select().from(users).where(eq(users.mobile, mobile)).limit(1);
    if (!user || user.status !== "active" || !user.isSuperadmin) {
      await recordFailedLogin(db, lockKey);
      return c.json({ error: "UNAUTHORIZED", message: "Invalid superadmin credentials" }, 401);
    }
    const valid = await verifyPassword(password, user.passwordHash);
    if (!valid) {
      await recordFailedLogin(db, lockKey);
      return c.json({ error: "UNAUTHORIZED", message: "Invalid superadmin credentials" }, 401);
    }
    if (user.totpSecret) {
      if (!body.totpCode?.trim()) {
        return c.json(
          { error: "TOTP_REQUIRED", totpRequired: true, message: "Enter your 6-digit authenticator code" },
          401,
        );
      }
      const totpOk = await verifyTotpOrBackup(db, user, body.totpCode);
      if (!totpOk) {
        await recordFailedLogin(db, lockKey);
        return c.json({ error: "UNAUTHORIZED", totpRequired: true, message: "Invalid 2FA code" }, 401);
      }
    }
    await clearFailedLogin(db, lockKey);
    const now = nowIso();
    await db.update(users).set({ lastLoginAt: now }).where(eq(users.id, user.id));
    await writeAuditLog(db, {
      societyId: null,
      userId: user.id,
      action: "auth.login",
      entity: "user",
      entityId: user.id,
      diff: { role: "superadmin", name: user.name },
    });
    const token = await signJwt(
      {
        sub: user.id,
        societyId: "__platform__",
        role: "superadmin",
        flatId: null,
        tv: user.tokenVersion,
      },
      c.env.JWT_SECRET,
    );
    return c.json({
      token,
      user: {
        id: user.id,
        name: user.name,
        nameMr: user.nameMr,
        mobile: user.mobile,
        avatarKey: user.avatarKey,
        mustChangePassword: Boolean(user.mustChangePassword),
        totpEnabled: Boolean(user.totpSecret),
        totpBackupCodesRemaining: user.totpBackupCodesJson
          ? (JSON.parse(user.totpBackupCodesJson) as string[]).length
          : 0,
      },
      society: {
        id: "__platform__",
        slug: "superadmin",
        name: "Platform Superadmin",
        address: "",
        city: "",
        registrationNo: null,
        upiId: null,
      },
      member: { role: "superadmin", flatId: null },
    });
  }

  const [society] = await db
    .select()
    .from(societies)
    .where(eq(societies.slug, societySlug))
    .limit(1);

  if (!society) {
    return c.json({ error: "NOT_FOUND", message: "Society not found" }, 404);
  }
  if (society.status === "suspended") {
    return c.json({ error: "FORBIDDEN", message: "Society is suspended" }, 403);
  }

  const [user] = await db.select().from(users).where(eq(users.mobile, mobile)).limit(1);
  if (!user || user.status !== "active") {
    await recordFailedLogin(db, lockKey);
    return c.json({ error: "UNAUTHORIZED", message: "Invalid credentials" }, 401);
  }

  const valid = await verifyPassword(password, user.passwordHash);
  if (!valid) {
    await recordFailedLogin(db, lockKey);
    return c.json({ error: "UNAUTHORIZED", message: "Invalid credentials" }, 401);
  }

  if (user.totpSecret) {
    if (!body.totpCode?.trim()) {
      return c.json(
        { error: "TOTP_REQUIRED", totpRequired: true, message: "Enter your 6-digit authenticator code" },
        401,
      );
    }
    const totpOk = await verifyTotpOrBackup(db, user, body.totpCode);
    if (!totpOk) {
      await recordFailedLogin(db, lockKey);
      return c.json({ error: "UNAUTHORIZED", totpRequired: true, message: "Invalid 2FA code" }, 401);
    }
  }

  const [member] = await db
    .select()
    .from(societyMembers)
    .where(and(eq(societyMembers.societyId, society.id), eq(societyMembers.userId, user.id)))
    .limit(1);

  if (!member) {
    return c.json({ error: "FORBIDDEN", message: "Not a member of this society" }, 403);
  }

  const now = nowIso();
  if (member.validTo && member.validTo < now) {
    return c.json({ error: "FORBIDDEN", message: "Membership expired" }, 403);
  }

  await clearFailedLogin(db, lockKey);
  await db.update(users).set({ lastLoginAt: now }).where(eq(users.id, user.id));
  await writeAuditLog(db, {
    societyId: society.id,
    userId: user.id,
    action: "auth.login",
    entity: "user",
    entityId: user.id,
    diff: { role: member.role, name: user.name },
  });

  const token = await signJwt(
    {
      sub: user.id,
      societyId: society.id,
      role: member.role as Role,
      flatId: member.flatId,
      tv: user.tokenVersion,
    },
    c.env.JWT_SECRET,
  );

  let flatNo: string | null = null;
  let flatOwnerName: string | null = null;
  if (member.flatId) {
    const [f] = await db
      .select({ flatNo: flats.flatNo })
      .from(flats)
      .where(eq(flats.id, member.flatId))
      .limit(1);
    flatNo = f?.flatNo ?? null;
    if (member.role === "tenant") {
      const [owner] = await db
        .select({ name: users.name })
        .from(societyMembers)
        .innerJoin(users, eq(societyMembers.userId, users.id))
        .where(
          and(
            eq(societyMembers.societyId, society.id),
            eq(societyMembers.flatId, member.flatId),
            eq(users.status, "active"),
            or(isNull(societyMembers.validTo), gte(societyMembers.validTo, now)),
            notInArray(societyMembers.role, ["tenant", "family", "guard", "staff", "auditor"]),
          ),
        )
        .orderBy(desc(societyMembers.isPrimary))
        .limit(1);
      flatOwnerName = owner?.name ?? null;
    }
  }

  return c.json({
    token,
    user: {
      id: user.id,
      name: user.name,
      nameMr: user.nameMr,
      mobile: user.mobile,
      avatarKey: user.avatarKey,
      mustChangePassword: Boolean(user.mustChangePassword),
    },
    society: {
      id: society.id,
      slug: society.slug,
      name: society.name,
      address: society.address,
      city: society.city,
      registrationNo: society.registrationNo,
      upiId: society.upiId,
      bankDetails: parseBankDetails(society.settingsJson),
    },
    member: {
      role: member.role,
      flatId: member.flatId,
      flatNo,
      flatOwnerName,
      validFrom: member.validFrom,
      validTo: member.validTo,
    },
  });
});

authRoutes.post("/accept-invite", async (c) => {
  const body = await c.req.json<{
    societySlug?: string;
    code?: string;
    mobile?: string;
    name?: string;
    password?: string;
  }>();

  const societySlug = body.societySlug?.trim().toLowerCase();
  const code = body.code?.trim();
  const mobile = normalizeIndianMobile(body.mobile);
  const name = body.name?.trim();
  const password = body.password;

  if (!mobile) {
    return c.json({ error: "BAD_REQUEST", message: INVALID_MOBILE_MSG }, 400);
  }
  if (!societySlug || !code || !name || !password || password.length < 6) {
    return c.json(
      { error: "BAD_REQUEST", message: "Valid societySlug, code, mobile, name and password (6+ chars) required" },
      400,
    );
  }

  const db = drizzle(c.env.DB);
  const clientIp =
    c.req.header("cf-connecting-ip") ||
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown";
  const lockKey = `invite:${societySlug}:${clientIp}`;
  if (await checkLoginLockout(db, lockKey)) {
    return c.json(
      { error: "TOO_MANY_REQUESTS", message: "Too many invite attempts. Try again in 15 minutes." },
      429,
    );
  }

  const [society] = await db.select().from(societies).where(eq(societies.slug, societySlug)).limit(1);
  if (!society) {
    await recordFailedLogin(db, lockKey);
    return c.json({ error: "NOT_FOUND", message: "Society not found" }, 404);
  }
  if (society.status !== "active" && society.status !== "trial") {
    return c.json({ error: "FORBIDDEN", message: "Society is suspended" }, 403);
  }

  const codeHash = await sha256Hex(code);
  const now = nowIso();
  const [invite] = await db
    .select()
    .from(invites)
    .where(
      and(
        eq(invites.societyId, society.id),
        eq(invites.codeHash, codeHash),
        isNull(invites.usedAt),
        gt(invites.expiresAt, now),
      ),
    )
    .limit(1);

  if (!invite) {
    await recordFailedLogin(db, lockKey);
    return c.json({ error: "BAD_REQUEST", message: "Invalid or expired invite code" }, 400);
  }
  if (invite.intendedMobile && invite.intendedMobile !== mobile) {
    await recordFailedLogin(db, lockKey);
    return c.json(
      { error: "FORBIDDEN", message: "This invite code was issued for a different mobile number." },
      403,
    );
  }

  const [existingUser] = await db.select().from(users).where(eq(users.mobile, mobile)).limit(1);
  if (existingUser) {
    if (existingUser.status !== "active") {
      return c.json({ error: "FORBIDDEN", message: "Account is inactive" }, 403);
    }
    const pwOk = await verifyPassword(password, existingUser.passwordHash);
    if (!pwOk) {
      await recordFailedLogin(db, lockKey);
      return c.json(
        {
          error: "UNAUTHORIZED",
          message: "An account with this mobile already exists. Enter your existing password to join this society.",
        },
        401,
      );
    }
    const [alreadyMember] = await db
      .select({ id: societyMembers.id })
      .from(societyMembers)
      .where(and(eq(societyMembers.societyId, society.id), eq(societyMembers.userId, existingUser.id)))
      .limit(1);
    if (alreadyMember) {
      return c.json({ error: "CONFLICT", message: "Already a member of this society" }, 409);
    }
  }

  const userId = existingUser ? existingUser.id : newId();

  if (!existingUser) {
    const passwordHash = await hashPassword(password);
    await db.insert(users).values({
      id: userId,
      mobile,
      name,
      passwordHash,
      status: "active",
      createdAt: now,
    });
  }

  await clearFailedLogin(db, lockKey);

  await db.batch([
    db.insert(societyMembers).values({
      id: newId(),
      societyId: society.id,
      userId,
      flatId: invite.flatId,
      role: invite.role,
      isPrimary: invite.role === "owner",
      validFrom: now,
      directoryOptIn: false,
    }),
    db
      .update(invites)
      .set({ usedBy: userId, usedAt: now })
      .where(eq(invites.id, invite.id)),
  ]);

  if (invite.role === "owner" && invite.flatId) {
    await db.insert(ownershipHistory).values({
      id: newId(),
      societyId: society.id,
      flatId: invite.flatId,
      userId,
      startDate: now,
      note: "Joined via owner invite",
    });
  }

  await writeAuditLog(db, {
    societyId: society.id,
    userId,
    action: "auth.accept_invite",
    entity: "invite",
    entityId: invite.id,
    diff: { role: invite.role, name: existingUser?.name ?? name },
  });

  const token = await signJwt(
    {
      sub: userId,
      societyId: society.id,
      role: invite.role as Role,
      flatId: invite.flatId,
      tv: existingUser ? existingUser.tokenVersion : 1,
    },
    c.env.JWT_SECRET,
  );

  return c.json({
    token,
    user: {
      id: userId,
      name: existingUser?.name ?? name,
      mobile,
      avatarKey: existingUser?.avatarKey ?? null,
    },
    society: { id: society.id, slug: society.slug, name: society.name, upiId: society.upiId },
    member: { role: invite.role, flatId: invite.flatId },
  }, 201);
});

authRoutes.get("/me", requireAuth, async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);

  const [userRow] = await db
    .select({
      id: users.id,
      name: users.name,
      nameMr: users.nameMr,
      mobile: users.mobile,
      avatarKey: users.avatarKey,
      mustChangePassword: users.mustChangePassword,
      totpSecret: users.totpSecret,
      totpBackupCodesJson: users.totpBackupCodesJson,
    })
    .from(users)
    .where(eq(users.id, auth.sub))
    .limit(1);

  const user = userRow
    ? {
        id: userRow.id,
        name: userRow.name,
        nameMr: userRow.nameMr,
        mobile: userRow.mobile,
        avatarKey: userRow.avatarKey,
        mustChangePassword: Boolean(userRow.mustChangePassword),
        totpEnabled: Boolean(userRow.totpSecret),
        totpBackupCodesRemaining: userRow.totpBackupCodesJson
          ? (JSON.parse(userRow.totpBackupCodesJson) as string[]).length
          : 0,
      }
    : null;

  if (auth.role === "superadmin") {
    return c.json({
      user,
      society: {
        id: "__platform__",
        slug: "superadmin",
        name: "Platform Superadmin",
        address: "",
        city: "",
        registrationNo: null,
        upiId: null,
      },
      member: { role: "superadmin", flatId: null },
    });
  }

  const [society] = await db
    .select({
      id: societies.id,
      slug: societies.slug,
      name: societies.name,
      address: societies.address,
      city: societies.city,
      registrationNo: societies.registrationNo,
      upiId: societies.upiId,
      settingsJson: societies.settingsJson,
    })
    .from(societies)
    .where(eq(societies.id, auth.societyId))
    .limit(1);

  const [memberRow] = await db
    .select({
      directoryOptIn: societyMembers.directoryOptIn,
      validFrom: societyMembers.validFrom,
      validTo: societyMembers.validTo,
    })
    .from(societyMembers)
    .where(and(eq(societyMembers.societyId, auth.societyId), eq(societyMembers.userId, auth.sub)))
    .limit(1);

  let flatNo: string | null = null;
  let flatOwnerName: string | null = null;
  if (auth.flatId && auth.societyId !== "__platform__") {
    const [f] = await db
      .select({ flatNo: flats.flatNo })
      .from(flats)
      .where(eq(flats.id, auth.flatId))
      .limit(1);
    flatNo = f?.flatNo ?? null;
    if (auth.role === "tenant") {
      const now = nowIso();
      const [owner] = await db
        .select({ name: users.name })
        .from(societyMembers)
        .innerJoin(users, eq(societyMembers.userId, users.id))
        .where(
          and(
            eq(societyMembers.societyId, auth.societyId),
            eq(societyMembers.flatId, auth.flatId),
            eq(users.status, "active"),
            or(isNull(societyMembers.validTo), gte(societyMembers.validTo, now)),
            notInArray(societyMembers.role, ["tenant", "family", "guard", "staff", "auditor"]),
          ),
        )
        .orderBy(desc(societyMembers.isPrimary))
        .limit(1);
      flatOwnerName = owner?.name ?? null;
    }
  }

  return c.json({
    user,
    society: society
      ? {
          id: society.id,
          slug: society.slug,
          name: society.name,
          address: society.address,
          city: society.city,
          registrationNo: society.registrationNo,
          upiId: society.upiId,
          bankDetails: parseBankDetails(society.settingsJson),
        }
      : null,
    member: {
      role: auth.role,
      flatId: auth.flatId,
      flatNo,
      flatOwnerName,
      validFrom: memberRow?.validFrom ?? null,
      validTo: memberRow?.validTo ?? null,
      directoryOptIn: memberRow?.directoryOptIn ?? false,
    },
  });
});

authRoutes.patch("/profile", requireAuth, async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    name?: string;
    nameMr?: string | null;
    mobile?: string;
    avatarKey?: string | null;
    directoryOptIn?: boolean;
    currentPassword?: string;
    newPassword?: string;
  }>();

  const db = drizzle(c.env.DB);
  const [user] = await db.select().from(users).where(eq(users.id, auth.sub)).limit(1);
  if (!user) {
    return c.json({ error: "NOT_FOUND", message: "User not found" }, 404);
  }

  let nextPasswordHash = user.passwordHash;
  if (body.newPassword) {
    if (!body.currentPassword) {
      return c.json({ error: "BAD_REQUEST", message: "Current password is required" }, 400);
    }
    if (body.newPassword.length < 6) {
      return c.json({ error: "BAD_REQUEST", message: "New password must be 6+ characters" }, 400);
    }
    const ok = await verifyPassword(body.currentPassword, user.passwordHash);
    if (!ok) {
      return c.json({ error: "UNAUTHORIZED", message: "Current password is incorrect" }, 401);
    }
    nextPasswordHash = await hashPassword(body.newPassword);
  }

  const nextAvatarKey =
    body.avatarKey === undefined
      ? user.avatarKey
      : body.avatarKey && body.avatarKey.startsWith(`societies/${auth.societyId}/avatars/`)
        ? body.avatarKey
        : null;

  let nextMobile = user.mobile;
  if (body.mobile !== undefined && body.mobile.trim() !== user.mobile) {
    const normalized = normalizeIndianMobile(body.mobile);
    if (!normalized) {
      return c.json({ error: "BAD_REQUEST", message: INVALID_MOBILE_MSG }, 400);
    }
    const [conflict] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.mobile, normalized))
      .limit(1);
    if (conflict && conflict.id !== user.id) {
      return c.json(
        { error: "CONFLICT", message: "This mobile number is already registered to another user" },
        409,
      );
    }
    nextMobile = normalized;
  }

  const nextName = body.name?.trim() || user.name;
  const nextNameMr =
    body.nameMr === undefined
      ? user.nameMr
      : body.nameMr?.trim()
        ? body.nameMr.trim().slice(0, 120)
        : null;

  await db
    .update(users)
    .set({
      name: nextName,
      nameMr: nextNameMr,
      mobile: nextMobile,
      avatarKey: nextAvatarKey,
      passwordHash: nextPasswordHash,
      ...(body.newPassword ? { tokenVersion: user.tokenVersion + 1, mustChangePassword: false } : {}),
    })
    .where(eq(users.id, auth.sub));

  if (body.newPassword) {
    await writeAuditLog(db, {
      societyId: auth.societyId === "__platform__" ? null : auth.societyId,
      userId: auth.sub,
      action: "auth.password_change",
      entity: "user",
      entityId: auth.sub,
    });
  }

  if (body.directoryOptIn !== undefined && auth.societyId !== "__platform__") {
    await db
      .update(societyMembers)
      .set({ directoryOptIn: Boolean(body.directoryOptIn) })
      .where(
        and(eq(societyMembers.societyId, auth.societyId), eq(societyMembers.userId, auth.sub)),
      );
  }

  const profileFields: string[] = [];
  if (nextName !== user.name) profileFields.push("name");
  if (nextNameMr !== user.nameMr) profileFields.push("nameMr");
  if (nextMobile !== user.mobile) profileFields.push("mobile");
  if (nextAvatarKey !== user.avatarKey) profileFields.push("avatar");
  if (body.directoryOptIn !== undefined && auth.societyId !== "__platform__") {
    profileFields.push("directoryOptIn");
  }
  if (profileFields.length > 0) {
    await writeAuditLog(db, {
      societyId: auth.societyId === "__platform__" ? null : auth.societyId,
      userId: auth.sub,
      action: "auth.profile_update",
      entity: "user",
      entityId: auth.sub,
      diff: { actorRole: auth.role, name: nextName, fields: profileFields },
    });
  }

  return c.json({
    user: {
      id: user.id,
      name: nextName,
      nameMr: nextNameMr,
      mobile: nextMobile,
      avatarKey: nextAvatarKey,
      mustChangePassword: body.newPassword ? false : Boolean(user.mustChangePassword),
    },
    directoryOptIn: body.directoryOptIn,
  });
});

authRoutes.post("/totp/setup", requireAuth, async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const [user] = await db
    .select({ mobile: users.mobile, totpSecret: users.totpSecret })
    .from(users)
    .where(eq(users.id, auth.sub))
    .limit(1);

  if (!user) return c.json({ error: "NOT_FOUND", message: "User not found" }, 404);
  const secret = generateTotpSecret();
  const otpauthUrl = `otpauth://totp/SocietyPortal:${user.mobile}?secret=${secret}&issuer=SocietyPortal`;
  return c.json({ secret, otpauthUrl, enabled: Boolean(user.totpSecret) });
});

authRoutes.post("/totp/enable", requireAuth, async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{ secret?: string; code?: string; currentPassword?: string }>();
  if (!body.secret || !body.code || !body.currentPassword) {
    return c.json(
      { error: "BAD_REQUEST", message: "secret, 6-digit code, and currentPassword are required" },
      400,
    );
  }
  const db = drizzle(c.env.DB);
  const [user] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, auth.sub))
    .limit(1);
  if (!user || !(await verifyPassword(body.currentPassword, user.passwordHash))) {
    return c.json({ error: "UNAUTHORIZED", message: "Current password is incorrect" }, 401);
  }
  const ok = await verifyTotp(body.secret, body.code);
  if (!ok) {
    return c.json({ error: "BAD_REQUEST", message: "Invalid 6-digit authenticator code" }, 400);
  }
  const backupCodes: string[] = [];
  const backupHashes: string[] = [];
  for (let i = 0; i < 8; i++) {
    const raw = crypto.getRandomValues(new Uint8Array(4));
    const code = Array.from(raw, (b) => b.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
    const formatted = `${code.slice(0, 4)}-${code.slice(4, 8)}`;
    backupCodes.push(formatted);
    backupHashes.push(await sha256Hex(formatted));
  }

  await db
    .update(users)
    .set({
      totpSecret: body.secret,
      totpBackupCodesJson: JSON.stringify(backupHashes),
    })
    .where(eq(users.id, auth.sub));
  await writeAuditLog(db, {
    societyId: auth.societyId === "__platform__" ? null : auth.societyId,
    userId: auth.sub,
    action: "auth.totp_enable",
    entity: "user",
    entityId: auth.sub,
  });
  return c.json({ ok: true, enabled: true, backupCodes });
});

authRoutes.post("/totp/disable", requireAuth, async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{ currentPassword?: string }>().catch(() => ({ currentPassword: undefined }));
  if (!body.currentPassword) {
    return c.json({ error: "BAD_REQUEST", message: "currentPassword is required to disable 2FA" }, 400);
  }
  const db = drizzle(c.env.DB);
  const [user] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, auth.sub))
    .limit(1);
  if (!user || !(await verifyPassword(body.currentPassword, user.passwordHash))) {
    return c.json({ error: "UNAUTHORIZED", message: "Current password is incorrect" }, 401);
  }
  await db
    .update(users)
    .set({ totpSecret: null, totpBackupCodesJson: null })
    .where(eq(users.id, auth.sub));
  await writeAuditLog(db, {
    societyId: auth.societyId === "__platform__" ? null : auth.societyId,
    userId: auth.sub,
    action: "auth.totp_disable",
    entity: "user",
    entityId: auth.sub,
  });
  return c.json({ ok: true, enabled: false });
});

authRoutes.post("/forgot-password", async (c) => {
  const body = await c.req.json<{ societySlug?: string; mobile?: string }>();
  const societySlug = body.societySlug?.trim().toLowerCase();
  const mobile = normalizeIndianMobile(body.mobile);
  if (!societySlug || !mobile) {
    return c.json(
      { error: "BAD_REQUEST", message: "Society slug and 10-digit Indian mobile are required." },
      400,
    );
  }

  const db = drizzle(c.env.DB);
  const [society] = await db
    .select({ id: societies.id, name: societies.name })
    .from(societies)
    .where(eq(societies.slug, societySlug))
    .limit(1);

  if (society) {
    const [user] = await db
      .select({ id: users.id, name: users.name, status: users.status })
      .from(users)
      .where(eq(users.mobile, mobile))
      .limit(1);
    if (user && user.status === "active") {
      const [member] = await db
        .select({ id: societyMembers.id })
        .from(societyMembers)
        .where(and(eq(societyMembers.societyId, society.id), eq(societyMembers.userId, user.id)))
        .limit(1);
      if (member) {
        await writeAuditLog(db, {
          societyId: society.id,
          userId: user.id,
          action: "auth.forgot_password_request",
          entity: "user",
          entityId: user.id,
          diff: { name: user.name, mobile },
        });
        const admins = await db
          .select({ userId: societyMembers.userId })
          .from(societyMembers)
          .where(
            and(
              eq(societyMembers.societyId, society.id),
              inArray(societyMembers.role, ["chairman", "secretary"]),
            ),
          );
        const adminIds = admins.map((a) => a.userId).filter((id) => id !== user.id);
        if (adminIds.length > 0) {
          const pushJob = sendPushToUsers(c.env, society.id, adminIds, {
            title: "Password Reset Request",
            body: `${user.name} (${mobile}) requested a password reset. Update it in Members Directory.`,
            url: "/members",
            tag: `pwd-req-${user.id}`,
          });
          try {
            c.executionCtx.waitUntil(pushJob);
          } catch {
            void pushJob;
          }
        }
      }
    }
  }

  return c.json({
    ok: true,
    message:
      "If your mobile is registered in this society, a reset request has been sent to your Society Chairman / Secretary.",
  });
});
