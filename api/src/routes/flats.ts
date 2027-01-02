import { and, desc, eq, gte, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import {
  bills,
  flats,
  invites,
  ownershipHistory,
  payments,
  societyMembers,
  tenantHistory,
  users,
} from "../db/schema";
import { writeAuditLog } from "../lib/audit";
import { generateInviteCode, generateTempPassword, hashPassword, sha256Hex } from "../lib/crypto";
import { newId, nowIso } from "../lib/ids";
import { INVALID_MOBILE_MSG, normalizeIndianMobile } from "../lib/phone";
import { getSocietyUsage } from "../lib/plans";
import { requireAuth, requireRole } from "../middleware/auth";
import {
  COMMITTEE_DIRECTORY_ROLES,
  COMMITTEE_ROLES,
  RESIDENT_ROLES,
  SOCIETY_ASSIGNABLE_ROLES,
  type AppVariables,
  type Env,
  type Role,
} from "../types";

export const flatRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

flatRoutes.use("*", requireAuth);

flatRoutes.get("/", async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const isCommittee = COMMITTEE_ROLES.includes(auth.role);

  const now = nowIso();
  const activeMembers = await db
    .select({ flatId: societyMembers.flatId })
    .from(societyMembers)
    .innerJoin(users, eq(societyMembers.userId, users.id))
    .where(
      and(
        eq(societyMembers.societyId, auth.societyId),
        eq(users.status, "active"),
        or(isNull(societyMembers.validTo), gte(societyMembers.validTo, now)),
      ),
    );
  const occupiedFlatIds = new Set(
    activeMembers.map((m) => m.flatId).filter((id): id is string => Boolean(id)),
  );

  if (isCommittee) {
    const rows = await db
      .select()
      .from(flats)
      .where(and(eq(flats.societyId, auth.societyId), isNull(flats.deletedAt)))
      .orderBy(flats.floor, flats.flatNo);
    return c.json({
      flats: rows.map((f) => ({ ...f, status: occupiedFlatIds.has(f.id) ? "occupied" : "vacant" })),
    });
  }

  if (!auth.flatId) {
    return c.json({ flats: [] });
  }

  const rows = await db
    .select()
    .from(flats)
    .where(and(eq(flats.societyId, auth.societyId), eq(flats.id, auth.flatId), isNull(flats.deletedAt)));
  return c.json({
    flats: rows.map((f) => ({ ...f, status: occupiedFlatIds.has(f.id) ? "occupied" : "vacant" })),
  });
});

flatRoutes.post("/", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    flatNo?: string;
    floor?: number;
    type?: string;
    areaSqft?: number;
    parkingSlots?: number;
    buildingId?: string | null;
  }>();

  const flatNo = body.flatNo?.trim();
  if (!flatNo) {
    return c.json({ error: "BAD_REQUEST", message: "flatNo is required" }, 400);
  }

  const db = drizzle(c.env.DB);
  const [dupFlat] = await db
    .select({ id: flats.id })
    .from(flats)
    .where(
      and(
        eq(flats.societyId, auth.societyId),
        sql`lower(${flats.flatNo}) = ${flatNo.toLowerCase()}`,
        body.buildingId ? eq(flats.buildingId, body.buildingId) : isNull(flats.buildingId),
        isNull(flats.deletedAt),
      ),
    )
    .limit(1);

  if (dupFlat) {
    return c.json(
      { error: "CONFLICT", message: `Flat ${flatNo} already exists in this society` },
      409,
    );
  }

  const usage = await getSocietyUsage(db, auth.societyId);
  if (usage.flatsCount >= usage.limits.maxFlats) {
    return c.json(
      {
        error: "PLAN_LIMIT_REACHED",
        message: `Plan limit reached: ${usage.plan} plan allows up to ${usage.limits.maxFlats} flats. Contact Superadmin to upgrade.`,
      },
      403,
    );
  }
  const id = newId();
  await db.insert(flats).values({
    id,
    societyId: auth.societyId,
    buildingId: body.buildingId ?? null,
    flatNo,
    floor: Number(body.floor ?? 0),
    type: body.type?.trim() || "2BHK",
    areaSqft: Number(body.areaSqft ?? 0),
    parkingSlots: Number(body.parkingSlots ?? 0),
    status: "vacant",
  });

  const [created] = await db.select().from(flats).where(eq(flats.id, id)).limit(1);
  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "flat.create",
    entity: "flat",
    entityId: id,
    diff: { flatNo },
  });
  return c.json({ flat: created }, 201);
});

flatRoutes.patch("/:id", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const flatId = c.req.param("id");
  const body = await c.req.json<{
    flatNo?: string;
    floor?: number;
    type?: string;
    areaSqft?: number;
    parkingSlots?: number;
    status?: "occupied" | "vacant";
  }>();

  const db = drizzle(c.env.DB);
  const [existing] = await db
    .select()
    .from(flats)
    .where(and(eq(flats.societyId, auth.societyId), eq(flats.id, flatId), isNull(flats.deletedAt)))
    .limit(1);

  if (!existing) {
    return c.json({ error: "NOT_FOUND", message: "Flat not found" }, 404);
  }

  const nextFlatNo = body.flatNo !== undefined ? body.flatNo.trim() : existing.flatNo;
  if (!nextFlatNo) {
    return c.json({ error: "BAD_REQUEST", message: "flatNo cannot be empty" }, 400);
  }

  if (nextFlatNo.toLowerCase() !== existing.flatNo.toLowerCase()) {
    const [dup] = await db
      .select({ id: flats.id })
      .from(flats)
      .where(
        and(
          eq(flats.societyId, auth.societyId),
          sql`lower(${flats.flatNo}) = ${nextFlatNo.toLowerCase()}`,
          existing.buildingId ? eq(flats.buildingId, existing.buildingId) : isNull(flats.buildingId),
          isNull(flats.deletedAt),
          ne(flats.id, flatId),
        ),
      )
      .limit(1);
    if (dup) {
      return c.json(
        { error: "CONFLICT", message: `Flat ${nextFlatNo} already exists in this society` },
        409,
      );
    }
  }

  await db
    .update(flats)
    .set({
      flatNo: nextFlatNo,
      floor: body.floor !== undefined ? Number(body.floor) : existing.floor,
      type: body.type !== undefined && body.type.trim() ? body.type.trim() : existing.type,
      areaSqft: body.areaSqft !== undefined ? Math.max(0, Number(body.areaSqft)) : existing.areaSqft,
      parkingSlots:
        body.parkingSlots !== undefined
          ? Math.max(0, Number(body.parkingSlots))
          : existing.parkingSlots,
      status: body.status === "vacant" ? "vacant" : body.status === "occupied" ? "occupied" : existing.status,
    })
    .where(eq(flats.id, flatId));

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "flat.update",
    entity: "flat",
    entityId: flatId,
    diff: { flatNo: nextFlatNo },
  });

  const [updated] = await db.select().from(flats).where(eq(flats.id, flatId)).limit(1);
  return c.json({ flat: updated });
});

flatRoutes.delete("/:id", requireRole("chairman"), async (c) => {
  const auth = c.get("auth");
  const flatId = c.req.param("id");
  const db = drizzle(c.env.DB);

  const [existing] = await db
    .select()
    .from(flats)
    .where(and(eq(flats.societyId, auth.societyId), eq(flats.id, flatId), isNull(flats.deletedAt)))
    .limit(1);

  if (!existing) {
    return c.json({ error: "NOT_FOUND", message: "Flat not found" }, 404);
  }

  const [[hasBill], [hasPay], [hasMember]] = await Promise.all([
    db.select({ id: bills.id }).from(bills).where(eq(bills.flatId, flatId)).limit(1),
    db.select({ id: payments.id }).from(payments).where(eq(payments.flatId, flatId)).limit(1),
    db
      .select({ id: societyMembers.id })
      .from(societyMembers)
      .where(and(eq(societyMembers.societyId, auth.societyId), eq(societyMembers.flatId, flatId)))
      .limit(1),
  ]);

  if (hasBill || hasPay || hasMember) {
    return c.json(
      {
        error: "CONFLICT",
        message: "Cannot delete a flat with existing bills, payments, or assigned residents.",
      },
      409,
    );
  }

  await db.update(flats).set({ deletedAt: nowIso() }).where(eq(flats.id, flatId));
  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "flat.delete",
    entity: "flat",
    entityId: flatId,
    diff: { flatNo: existing.flatNo },
  });

  return c.json({ ok: true });
});

flatRoutes.post("/import", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    rows?: Array<{
      flatNo?: string;
      floor?: number;
      type?: string;
      areaSqft?: number;
      parkingSlots?: number;
      memberName?: string;
      mobile?: string;
    }>;
  }>();

  const rows = (body.rows ?? [])
    .map((r) => ({
      flatNo: String(r.flatNo ?? "").trim(),
      floor: Number(r.floor ?? 0),
      type: String(r.type ?? "2BHK").trim() || "2BHK",
      areaSqft: Number(r.areaSqft ?? 0),
      parkingSlots: Number(r.parkingSlots ?? 0),
      memberName: String(r.memberName ?? "").trim(),
      mobileRaw: String(r.mobile ?? "").trim(),
    }))
    .filter((r) => r.flatNo.length > 0);

  if (rows.length === 0) {
    return c.json({ error: "BAD_REQUEST", message: "No valid flat rows provided" }, 400);
  }
  if (rows.length > 500) {
    return c.json({ error: "BAD_REQUEST", message: "Maximum 500 flats per import" }, 400);
  }

  const db = drizzle(c.env.DB);
  const now = nowIso();
  const existing = await db
    .select({ id: flats.id, flatNo: flats.flatNo, status: flats.status })
    .from(flats)
    .where(and(eq(flats.societyId, auth.societyId), isNull(flats.deletedAt)));

  const flatIdByNo = new Map<string, string>(
    existing.map((f) => [f.flatNo.toLowerCase(), f.id]),
  );
  const seenNos = new Set(flatIdByNo.keys());

  const toInsertFlats = rows
    .filter((r) => {
      const key = r.flatNo.toLowerCase();
      if (seenNos.has(key)) return false;
      seenNos.add(key);
      return true;
    })
    .map((r) => {
      const id = newId();
      flatIdByNo.set(r.flatNo.toLowerCase(), id);
      return {
        id,
        societyId: auth.societyId,
        buildingId: null,
        flatNo: r.flatNo,
        floor: Number.isFinite(r.floor) ? r.floor : 0,
        type: r.type,
        areaSqft: Number.isFinite(r.areaSqft) ? r.areaSqft : 0,
        parkingSlots: Number.isFinite(r.parkingSlots) ? r.parkingSlots : 0,
        status: "vacant",
      };
    });

  const usage = await getSocietyUsage(db, auth.societyId);
  if (toInsertFlats.length > 0 && usage.flatsCount + toInsertFlats.length > usage.limits.maxFlats) {
    return c.json(
      {
        error: "PLAN_LIMIT_REACHED",
        message: `Import exceeds ${usage.plan} plan limit (${usage.flatsCount}/${usage.limits.maxFlats} flats used). Contact Superadmin to upgrade.`,
      },
      403,
    );
  }

  // Prepare optional member rows
  const memberCandidates: Array<{
    flatNo: string;
    flatId: string;
    name: string;
    mobile: string;
  }> = [];
  const membersSkipped: Array<{ flatNo: string; mobile: string; reason: string }> = [];

  for (const r of rows) {
    if (!r.memberName && !r.mobileRaw) continue;
    if (!r.memberName || !r.mobileRaw) {
      membersSkipped.push({
        flatNo: r.flatNo,
        mobile: r.mobileRaw || "-",
        reason: "Both Member Name and Mobile Number are required",
      });
      continue;
    }
    const mobile = normalizeIndianMobile(r.mobileRaw);
    if (!mobile) {
      membersSkipped.push({
        flatNo: r.flatNo,
        mobile: r.mobileRaw,
        reason: INVALID_MOBILE_MSG,
      });
      continue;
    }
    const flatId = flatIdByNo.get(r.flatNo.toLowerCase());
    if (!flatId) continue;
    memberCandidates.push({ flatNo: r.flatNo, flatId, name: r.memberName, mobile });
  }

  const userByMobile = new Map<string, string>();
  const existingSocietyUserIds = new Set<string>();
  if (memberCandidates.length > 0) {
    const candidateMobiles = Array.from(new Set(memberCandidates.map((m) => m.mobile)));
    for (let i = 0; i < candidateMobiles.length; i += 50) {
      const foundUsers = await db
        .select({ id: users.id, mobile: users.mobile })
        .from(users)
        .where(inArray(users.mobile, candidateMobiles.slice(i, i + 50)));
      for (const u of foundUsers) {
        userByMobile.set(u.mobile, u.id);
      }
    }
    const existingSocietyMembers = await db
      .select({ userId: societyMembers.userId })
      .from(societyMembers)
      .where(eq(societyMembers.societyId, auth.societyId));
    for (const sm of existingSocietyMembers) {
      existingSocietyUserIds.add(sm.userId);
    }
  }

  const toInsertUsers: Array<{
    id: string;
    mobile: string;
    name: string;
    passwordHash: string;
    mustChangePassword: boolean;
    status: string;
    createdAt: string;
  }> = [];
  const toInsertMembers: Array<{
    id: string;
    societyId: string;
    userId: string;
    flatId: string;
    role: string;
    isPrimary: boolean;
    validFrom: string;
    directoryOptIn: boolean;
  }> = [];
  const credentials: Array<{
    flatNo: string;
    name: string;
    mobile: string;
    tempPassword: string;
  }> = [];
  const occupiedFlatIds = new Set<string>();
  const queuedMobiles = new Set<string>();

  for (const cand of memberCandidates) {
    if (queuedMobiles.has(cand.mobile)) {
      membersSkipped.push({
        flatNo: cand.flatNo,
        mobile: cand.mobile,
        reason: "Duplicate mobile in import",
      });
      continue;
    }

    let userId = userByMobile.get(cand.mobile);
    if (userId && existingSocietyUserIds.has(userId)) {
      membersSkipped.push({
        flatNo: cand.flatNo,
        mobile: cand.mobile,
        reason: "Already a member of this society",
      });
      continue;
    }

    queuedMobiles.add(cand.mobile);
    if (!userId) {
      userId = newId();
      const tempPassword = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) =>
        "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789"[b % 55],
      ).join("");
      const passwordHash = await hashPassword(tempPassword);
      toInsertUsers.push({
        id: userId,
        mobile: cand.mobile,
        name: cand.name,
        passwordHash,
        mustChangePassword: true,
        status: "active",
        createdAt: now,
      });
      credentials.push({
        flatNo: cand.flatNo,
        name: cand.name,
        mobile: cand.mobile,
        tempPassword,
      });
    }

    toInsertMembers.push({
      id: newId(),
      societyId: auth.societyId,
      userId,
      flatId: cand.flatId,
      role: "owner",
      isPrimary: true,
      validFrom: now,
      directoryOptIn: false,
    });
    occupiedFlatIds.add(cand.flatId);
  }

  if (toInsertMembers.length > 0 && usage.membersCount + toInsertMembers.length > usage.limits.maxMembers) {
    return c.json(
      {
        error: "PLAN_LIMIT_REACHED",
        message: `Import exceeds ${usage.plan} plan limit (${usage.membersCount}/${usage.limits.maxMembers} members used). Contact Superadmin to upgrade.`,
      },
      403,
    );
  }

  // D1 SQLite limit is 100 bound parameters per statement (chunk by 5 for safety)
  for (let i = 0; i < toInsertFlats.length; i += 5) {
    await db
      .insert(flats)
      .values(toInsertFlats.slice(i, i + 5))
      .onConflictDoNothing();
  }
  for (let i = 0; i < toInsertUsers.length; i += 5) {
    await db
      .insert(users)
      .values(toInsertUsers.slice(i, i + 5))
      .onConflictDoNothing();
  }
  for (let i = 0; i < toInsertMembers.length; i += 5) {
    await db
      .insert(societyMembers)
      .values(toInsertMembers.slice(i, i + 5))
      .onConflictDoNothing();
  }
  const importOwnershipRows = toInsertMembers.map((m) => ({
    id: newId(),
    societyId: auth.societyId,
    flatId: m.flatId,
    userId: m.userId,
    startDate: now.slice(0, 10),
    endDate: null,
    note: "Added via flat CSV import",
  }));
  for (let i = 0; i < importOwnershipRows.length; i += 5) {
    await db
      .insert(ownershipHistory)
      .values(importOwnershipRows.slice(i, i + 5))
      .onConflictDoNothing();
  }
  const occupiedIds = Array.from(occupiedFlatIds);
  for (let i = 0; i < occupiedIds.length; i += 20) {
    await db
      .update(flats)
      .set({ status: "occupied" })
      .where(and(eq(flats.societyId, auth.societyId), inArray(flats.id, occupiedIds.slice(i, i + 20))));
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "flat.import",
    entity: "flat",
    entityId: auth.societyId,
    diff: {
      flatsImported: toInsertFlats.length,
      flatsSkipped: rows.length - toInsertFlats.length,
      membersCreated: toInsertMembers.length,
      membersSkipped: membersSkipped.length,
    },
  });

  return c.json(
    {
      importedCount: toInsertFlats.length,
      skippedCount: rows.length - toInsertFlats.length,
      membersCreatedCount: toInsertMembers.length,
      membersSkipped,
      credentials,
    },
    201,
  );
});

flatRoutes.get("/:id/members", async (c) => {
  const auth = c.get("auth");
  const flatId = c.req.param("id");
  const canViewFlatMembers = auth.role === "chairman" || auth.role === "secretary";

  if (!canViewFlatMembers && auth.flatId !== flatId) {
    return c.json({ error: "FORBIDDEN", message: "Only chairman or secretary can view flat residents" }, 403);
  }

  const db = drizzle(c.env.DB);
  const [flat] = await db
    .select({ id: flats.id })
    .from(flats)
    .where(and(eq(flats.societyId, auth.societyId), eq(flats.id, flatId), isNull(flats.deletedAt)))
    .limit(1);

  if (!flat) {
    return c.json({ error: "NOT_FOUND", message: "Flat not found" }, 404);
  }

  const rows = await db
    .select({
      id: societyMembers.id,
      role: societyMembers.role,
      isPrimary: societyMembers.isPrimary,
      validFrom: societyMembers.validFrom,
      validTo: societyMembers.validTo,
      userId: users.id,
      name: users.name,
      mobile: users.mobile,
    })
    .from(societyMembers)
    .innerJoin(users, eq(societyMembers.userId, users.id))
    .where(and(eq(societyMembers.societyId, auth.societyId), eq(societyMembers.flatId, flatId)));

  const historyRows = await db
    .select({
      id: ownershipHistory.id,
      name: users.name,
      startDate: ownershipHistory.startDate,
      endDate: ownershipHistory.endDate,
      note: ownershipHistory.note,
    })
    .from(ownershipHistory)
    .innerJoin(users, eq(ownershipHistory.userId, users.id))
    .where(and(eq(ownershipHistory.societyId, auth.societyId), eq(ownershipHistory.flatId, flatId)))
    .orderBy(desc(ownershipHistory.startDate));

  return c.json({ members: rows, ownershipHistory: historyRows });
});

flatRoutes.post("/:id/invite", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const flatId = c.req.param("id");
  const body = await c.req.json<{ role?: Role; expiresInDays?: number; mobile?: string }>();
  const role: Role = body.role ?? "owner";
  const intendedMobile = normalizeIndianMobile(body.mobile ?? "");
  if (!intendedMobile) {
    return c.json({ error: "BAD_REQUEST", message: INVALID_MOBILE_MSG }, 400);
  }

  if (!SOCIETY_ASSIGNABLE_ROLES.includes(role)) {
    return c.json({ error: "BAD_REQUEST", message: "Invalid role" }, 400);
  }
  if (auth.role !== "chairman" && !RESIDENT_ROLES.includes(role)) {
    return c.json(
      { error: "FORBIDDEN", message: "Only Chairman can invite committee or manager roles" },
      403,
    );
  }

  const db = drizzle(c.env.DB);
  const [flat] = await db
    .select({ id: flats.id, flatNo: flats.flatNo })
    .from(flats)
    .where(and(eq(flats.societyId, auth.societyId), eq(flats.id, flatId), isNull(flats.deletedAt)))
    .limit(1);

  if (!flat) {
    return c.json({ error: "NOT_FOUND", message: "Flat not found" }, 404);
  }

  const now = nowIso();
  // Revoke any previous unused invites for the same flat & role
  await db
    .update(invites)
    .set({ expiresAt: now })
    .where(
      and(
        eq(invites.societyId, auth.societyId),
        eq(invites.flatId, flat.id),
        eq(invites.role, role),
        isNull(invites.usedAt),
      ),
    );

  const rawCode = generateInviteCode();
  const codeHash = await sha256Hex(rawCode);
  const expiresAt = new Date(
    Date.now() + (body.expiresInDays ?? 7) * 24 * 60 * 60 * 1000,
  ).toISOString();

  await db.insert(invites).values({
    id: newId(),
    societyId: auth.societyId,
    flatId: flat.id,
    codeHash,
    role,
    intendedMobile,
    expiresAt,
    createdAt: now,
  });

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "flat.invite_create",
    entity: "invite",
    entityId: flat.id,
    diff: { actorRole: auth.role, flatNo: flat.flatNo, role },
  });

  return c.json({ code: rawCode, role, expiresAt }, 201);
});

flatRoutes.post("/:id/assign", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const flatId = c.req.param("id");
  const body = await c.req.json<{
    mobile?: string;
    name?: string;
    role?: "owner" | "tenant" | "family";
    validTo?: string | null;
    temporaryPassword?: string;
  }>();

  const mobile = normalizeIndianMobile(body.mobile);
  const name = body.name?.trim();
  const role = body.role ?? "owner";

  if (!mobile) {
    return c.json({ error: "BAD_REQUEST", message: INVALID_MOBILE_MSG }, 400);
  }
  if (!name) {
    return c.json({ error: "BAD_REQUEST", message: "name is required" }, 400);
  }
  if (!RESIDENT_ROLES.includes(role)) {
    return c.json({ error: "BAD_REQUEST", message: "Only resident roles allowed on flat assign" }, 400);
  }

  const db = drizzle(c.env.DB);
  const [flat] = await db
    .select({ id: flats.id })
    .from(flats)
    .where(and(eq(flats.societyId, auth.societyId), eq(flats.id, flatId), isNull(flats.deletedAt)))
    .limit(1);

  if (!flat) {
    return c.json({ error: "NOT_FOUND", message: "Flat not found" }, 404);
  }

  const now = nowIso();
  const [existingUser] = await db.select().from(users).where(eq(users.mobile, mobile)).limit(1);
  const userId = existingUser ? existingUser.id : newId();

  let tempPassword: string | null = null;
  if (!existingUser) {
    const rawPass = body.temporaryPassword?.trim() || generateTempPassword();
    if (!body.temporaryPassword?.trim()) tempPassword = rawPass;
    const passwordHash = await hashPassword(rawPass);
    await db.insert(users).values({
      id: userId,
      mobile,
      name,
      passwordHash,
      mustChangePassword: !body.temporaryPassword?.trim(),
      status: "active",
      createdAt: now,
    });
  }

  const [existingMember] = await db
    .select()
    .from(societyMembers)
    .where(and(eq(societyMembers.societyId, auth.societyId), eq(societyMembers.userId, userId)))
    .limit(1);

  if (existingMember) {
    const isExistingCommittee = COMMITTEE_DIRECTORY_ROLES.includes(existingMember.role as Role);
    if (isExistingCommittee && auth.role !== "chairman") {
      return c.json(
        { error: "FORBIDDEN", message: "Only Chairman can reassign a committee or manager account" },
        403,
      );
    }
    await db
      .update(societyMembers)
      .set({
        flatId,
        role: isExistingCommittee ? existingMember.role : role,
        isPrimary: role === "owner" || existingMember.isPrimary,
        validFrom: now,
        validTo: isExistingCommittee ? null : body.validTo || null,
      })
      .where(eq(societyMembers.id, existingMember.id));
  } else {
    await db.insert(societyMembers).values({
      id: newId(),
      societyId: auth.societyId,
      userId,
      flatId,
      role,
      isPrimary: role === "owner",
      validFrom: now,
      validTo: body.validTo || null,
      directoryOptIn: false,
    });
  }

  if (role === "owner") {
    await db.insert(ownershipHistory).values({
      id: newId(),
      societyId: auth.societyId,
      flatId,
      userId,
      startDate: now,
      note: "Assigned owner",
    });
  } else if (role === "tenant") {
    await db.insert(tenantHistory).values({
      id: newId(),
      societyId: auth.societyId,
      flatId,
      userId,
      startDate: now,
      endDate: body.validTo || null,
      note: "Assigned tenant",
    });
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "flat.assign_resident",
    entity: "flat",
    entityId: flatId,
    diff: { actorRole: auth.role, userId, role },
  });

  return c.json({ ok: true, userId, role, validTo: body.validTo || null, tempPassword }, 201);
});

flatRoutes.post("/:id/transfer", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const flatId = c.req.param("id");
  const body = await c.req.json<{
    newOwnerName?: string;
    newOwnerMobile?: string;
    generateInvite?: boolean;
    note?: string;
  }>();

  const db = drizzle(c.env.DB);
  const [flat] = await db
    .select({ id: flats.id, flatNo: flats.flatNo })
    .from(flats)
    .where(and(eq(flats.societyId, auth.societyId), eq(flats.id, flatId), isNull(flats.deletedAt)))
    .limit(1);

  if (!flat) {
    return c.json({ error: "NOT_FOUND", message: "Flat not found" }, 404);
  }

  const now = nowIso();

  // 1. Revoke existing owner(s) on this flat (unless they hold a committee role)
  const currentMembers = await db
    .select()
    .from(societyMembers)
    .where(and(eq(societyMembers.societyId, auth.societyId), eq(societyMembers.flatId, flatId)));

  for (const m of currentMembers) {
    if (m.role === "owner" || m.role === "family") {
      await db
        .update(societyMembers)
        .set({ flatId: null, validTo: now })
        .where(eq(societyMembers.id, m.id));
    }
  }

  await db
    .update(ownershipHistory)
    .set({ endDate: now })
    .where(
      and(
        eq(ownershipHistory.societyId, auth.societyId),
        eq(ownershipHistory.flatId, flatId),
        isNull(ownershipHistory.endDate),
      ),
    );

  // 2. Either generate an invite code for the buyer OR onboard them directly
  if (body.generateInvite) {
    const intendedMobile = normalizeIndianMobile(body.newOwnerMobile ?? "");
    if (!intendedMobile) {
      return c.json({ error: "BAD_REQUEST", message: INVALID_MOBILE_MSG }, 400);
    }
    const rawCode = generateInviteCode();
    const codeHash = await sha256Hex(rawCode);
    const expiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();

    await db.insert(invites).values({
      id: newId(),
      societyId: auth.societyId,
      flatId: flat.id,
      codeHash,
      role: "owner",
      intendedMobile,
      expiresAt,
      createdAt: now,
    });

    await writeAuditLog(db, {
      societyId: auth.societyId,
      userId: auth.sub,
      action: "flat.transfer",
      entity: "flat",
      entityId: flat.id,
      diff: { actorRole: auth.role, flatNo: flat.flatNo, mode: "invite" },
    });

    return c.json({ ok: true, mode: "invite", code: rawCode, expiresAt }, 201);
  }

  const name = body.newOwnerName?.trim();
  const mobile = normalizeIndianMobile(body.newOwnerMobile);
  if (!mobile) {
    return c.json({ error: "BAD_REQUEST", message: INVALID_MOBILE_MSG }, 400);
  }
  if (!name) {
    return c.json({ error: "BAD_REQUEST", message: "newOwnerName is required" }, 400);
  }

  const [existingUser] = await db.select().from(users).where(eq(users.mobile, mobile)).limit(1);
  const userId = existingUser ? existingUser.id : newId();

  let tempPassword: string | null = null;
  if (!existingUser) {
    tempPassword = generateTempPassword();
    const passwordHash = await hashPassword(tempPassword);
    await db.insert(users).values({
      id: userId,
      mobile,
      name,
      passwordHash,
      mustChangePassword: true,
      status: "active",
      createdAt: now,
    });
  }

  const [existingMember] = await db
    .select()
    .from(societyMembers)
    .where(and(eq(societyMembers.societyId, auth.societyId), eq(societyMembers.userId, userId)))
    .limit(1);

  if (existingMember) {
    const isExistingCommittee = COMMITTEE_DIRECTORY_ROLES.includes(existingMember.role as Role);
    if (isExistingCommittee && auth.role !== "chairman") {
      return c.json(
        { error: "FORBIDDEN", message: "Only Chairman can transfer a flat to a committee account" },
        403,
      );
    }
    await db
      .update(societyMembers)
      .set({
        flatId: flat.id,
        role: isExistingCommittee ? existingMember.role : "owner",
        isPrimary: true,
        validFrom: now,
        validTo: null,
      })
      .where(eq(societyMembers.id, existingMember.id));
  } else {
    await db.insert(societyMembers).values({
      id: newId(),
      societyId: auth.societyId,
      userId,
      flatId: flat.id,
      role: "owner",
      isPrimary: true,
      validFrom: now,
      validTo: null,
      directoryOptIn: false,
    });
  }

  await db.insert(ownershipHistory).values({
    id: newId(),
    societyId: auth.societyId,
    flatId: flat.id,
    userId,
    startDate: now,
    note: body.note?.trim() || "Flat sale / ownership transfer",
  });

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "flat.transfer",
    entity: "flat",
    entityId: flat.id,
    diff: { actorRole: auth.role, flatNo: flat.flatNo, mode: "assigned", newOwnerName: name },
  });

  return c.json({ ok: true, mode: "assigned", userId, tempPassword }, 201);
});

flatRoutes.patch("/:id/members/:memberId", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const flatId = c.req.param("id");
  const memberId = c.req.param("memberId");
  const body = await c.req.json<{ validTo?: string | null; remove?: boolean }>();

  const db = drizzle(c.env.DB);
  const [member] = await db
    .select()
    .from(societyMembers)
    .where(
      and(
        eq(societyMembers.societyId, auth.societyId),
        eq(societyMembers.flatId, flatId),
        eq(societyMembers.id, memberId),
      ),
    )
    .limit(1);

  if (!member) {
    return c.json({ error: "NOT_FOUND", message: "Member not found" }, 404);
  }

  if (body.remove) {
    const now = nowIso();
    const isCommitteeMember = COMMITTEE_ROLES.includes(member.role as Role);
    await db
      .update(societyMembers)
      .set({
        flatId: null,
        validTo: member.role === "tenant" && !isCommitteeMember ? now : null,
      })
      .where(eq(societyMembers.id, member.id));
    if (member.role === "owner" || isCommitteeMember) {
      await db
        .update(ownershipHistory)
        .set({ endDate: now })
        .where(
          and(
            eq(ownershipHistory.societyId, auth.societyId),
            eq(ownershipHistory.flatId, flatId),
            eq(ownershipHistory.userId, member.userId),
            isNull(ownershipHistory.endDate),
          ),
        );
    }
    await writeAuditLog(db, {
      societyId: auth.societyId,
      userId: auth.sub,
      action: "flat.resident_remove",
      entity: "society_member",
      entityId: member.id,
      diff: { actorRole: auth.role, flatId, role: member.role },
    });
    return c.json({ ok: true, removed: true });
  }

  await db
    .update(societyMembers)
    .set({ validTo: body.validTo ?? null })
    .where(eq(societyMembers.id, member.id));

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "flat.resident_update",
    entity: "society_member",
    entityId: member.id,
    diff: { actorRole: auth.role, flatId, validTo: body.validTo ?? null },
  });

  return c.json({ ok: true, validTo: body.validTo ?? null });
});
