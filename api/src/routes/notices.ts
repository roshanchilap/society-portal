import { and, count, desc, eq, gte, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { flats, noticeInvitees, noticeReads, notices, societyMembers, users } from "../db/schema";
import { writeAuditLog } from "../lib/audit";
import { newId, nowIso } from "../lib/ids";
import { buildPaginationMeta, parsePagination } from "../lib/pagination";
import { sendPushToSociety, sendPushToUsers } from "../lib/webpush";
import { requireAuth, requireRole } from "../middleware/auth";
import { type AppVariables, type Env, type Role } from "../types";

export const noticeRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

const NOTICE_AUDIENCES = new Set(["all", "committee", "selected"]);
const NOTICE_COMMITTEE_ROLES: readonly Role[] = [
  "chairman",
  "treasurer",
  "secretary",
  "committee",
];

function isNoticeManager(role: Role): boolean {
  return role === "chairman" || role === "secretary";
}

function canViewNotice(
  notice: { audience: string; publishedBy: string },
  auth: { sub: string; role: Role },
  isInvited: boolean,
): boolean {
  if (notice.audience === "all") return true;
  if (notice.audience === "committee") return NOTICE_COMMITTEE_ROLES.includes(auth.role);
  if (notice.audience === "owners") return auth.role !== "tenant";
  if (notice.audience === "tenants") return auth.role === "tenant" || isNoticeManager(auth.role);
  // selected
  return isInvited || notice.publishedBy === auth.sub || isNoticeManager(auth.role);
}

noticeRoutes.use("*", requireAuth);

/** Active member list for Selected-members audience picker (Chairman/Secretary only) */
noticeRoutes.get("/members", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const now = nowIso();
  const rows = await db
    .select({
      userId: users.id,
      name: users.name,
      role: societyMembers.role,
      flatNo: flats.flatNo,
    })
    .from(societyMembers)
    .innerJoin(users, eq(societyMembers.userId, users.id))
    .leftJoin(flats, eq(societyMembers.flatId, flats.id))
    .where(
      and(
        eq(societyMembers.societyId, auth.societyId),
        eq(users.status, "active"),
        or(isNull(societyMembers.validTo), gte(societyMembers.validTo, now)),
      ),
    )
    .orderBy(flats.flatNo, users.name);
  const byUser = new Map<string, { userId: string; name: string; role: string; flatNo: string | null }>();
  for (const r of rows) {
    if (!byUser.has(r.userId)) byUser.set(r.userId, r);
  }
  return c.json({ members: Array.from(byUser.values()) });
});

noticeRoutes.get("/", async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const { page, limit, offset } = parsePagination(c, 12, 100, 100);
  const filter = c.req.query("filter")?.trim(); // active | archived | all
  const category = c.req.query("category")?.trim();
  const todayIst = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);

  const conditions: SQL[] = [eq(notices.societyId, auth.societyId), isNull(notices.deletedAt)];
  if (category && category !== "all") {
    conditions.push(eq(notices.category, category));
  }
  if (filter === "active") {
    conditions.push(or(isNull(notices.expiresAt), gte(notices.expiresAt, todayIst))!);
  } else if (filter === "archived") {
    conditions.push(lt(notices.expiresAt, todayIst));
  }

  const now = nowIso();
  const [rows, myInvRows, allInvRows, activeMembersRows] = await Promise.all([
    db
      .select({
        id: notices.id,
        title: notices.title,
        body: notices.body,
        category: notices.category,
        audience: notices.audience,
        attachmentKey: notices.attachmentKey,
        pinned: notices.pinned,
        expiresAt: notices.expiresAt,
        publishedBy: notices.publishedBy,
        publishedAt: notices.publishedAt,
        authorName: users.name,
      })
      .from(notices)
      .innerJoin(users, eq(notices.publishedBy, users.id))
      .where(and(...conditions))
      .orderBy(
        desc(
          sql`CASE WHEN ${notices.pinned} = 1 AND (${notices.expiresAt} IS NULL OR ${notices.expiresAt} >= ${todayIst}) THEN 1 ELSE 0 END`,
        ),
        desc(notices.publishedAt),
      ),
    db
      .select({ noticeId: noticeInvitees.noticeId })
      .from(noticeInvitees)
      .where(and(eq(noticeInvitees.societyId, auth.societyId), eq(noticeInvitees.userId, auth.sub))),
    db
      .select({ noticeId: noticeInvitees.noticeId, userId: noticeInvitees.userId })
      .from(noticeInvitees)
      .where(eq(noticeInvitees.societyId, auth.societyId)),
    db
      .select({ userId: societyMembers.userId, role: societyMembers.role })
      .from(societyMembers)
      .innerJoin(users, eq(societyMembers.userId, users.id))
      .where(
        and(
          eq(societyMembers.societyId, auth.societyId),
          eq(users.status, "active"),
          or(isNull(societyMembers.validTo), gte(societyMembers.validTo, now)),
        ),
      ),
  ]);

  const myInvSet = new Set(myInvRows.map((i) => i.noticeId));
  const invIdsByNotice = new Map<string, string[]>();
  for (const r of allInvRows) {
    const arr = invIdsByNotice.get(r.noticeId) ?? [];
    arr.push(r.userId);
    invIdsByNotice.set(r.noticeId, arr);
  }
  const activeAllIds = new Set(activeMembersRows.map((m) => m.userId));
  const activeCommIds = new Set(
    activeMembersRows
      .filter((m) => NOTICE_COMMITTEE_ROLES.includes(m.role as Role))
      .map((m) => m.userId),
  );
  const activeOwnerIds = new Set(
    activeMembersRows.filter((m) => m.role !== "tenant").map((m) => m.userId),
  );
  const activeTenantIds = new Set(
    activeMembersRows.filter((m) => m.role === "tenant").map((m) => m.userId),
  );

  const visibleRows = rows.filter((n) => canViewNotice(n, auth, myInvSet.has(n.id)));
  const paged = visibleRows.slice(offset, offset + limit);
  const pageIds = paged.map((r) => r.id);

  const reads =
    pageIds.length > 0
      ? await db
          .select({ noticeId: noticeReads.noticeId, userId: noticeReads.userId })
          .from(noticeReads)
          .where(and(eq(noticeReads.societyId, auth.societyId), inArray(noticeReads.noticeId, pageIds)))
      : [];

  const readUsersByNotice = new Map<string, Set<string>>();
  const myReads = new Set<string>();
  for (const r of reads) {
    const s = readUsersByNotice.get(r.noticeId) ?? new Set<string>();
    s.add(r.userId);
    readUsersByNotice.set(r.noticeId, s);
    if (r.userId === auth.sub) myReads.add(r.noticeId);
  }

  const isMgr = isNoticeManager(auth.role);
  const mapped = paged.map((n) => {
    const isExpired = Boolean(n.expiresAt && n.expiresAt < todayIst);
    let audienceSet: Set<string>;
    if (n.audience === "committee") {
      audienceSet = activeCommIds;
    } else if (n.audience === "selected") {
      audienceSet = new Set((invIdsByNotice.get(n.id) ?? []).filter((uid) => activeAllIds.has(uid)));
    } else if (n.audience === "owners") {
      audienceSet = activeOwnerIds;
    } else if (n.audience === "tenants") {
      audienceSet = activeTenantIds;
    } else {
      audienceSet = activeAllIds;
    }
    const readSetForNotice = readUsersByNotice.get(n.id) ?? new Set<string>();
    let readCount = 0;
    for (const uid of readSetForNotice) {
      if (audienceSet.has(uid)) readCount++;
    }
    return {
      ...n,
      pinned: n.pinned && !isExpired,
      isExpired,
      readCount,
      totalMembers: audienceSet.size,
      isRead: myReads.has(n.id),
      ...(isMgr && n.audience === "selected" ? { inviteeUserIds: invIdsByNotice.get(n.id) ?? [] } : {}),
    };
  });

  return c.json({
    notices: mapped,
    pagination: buildPaginationMeta(page, limit, visibleRows.length),
  });
});

noticeRoutes.get("/:id", async (c) => {
  const auth = c.get("auth");
  const noticeId = c.req.param("id");
  const db = drizzle(c.env.DB);
  const [n] = await db
    .select({
      id: notices.id,
      title: notices.title,
      body: notices.body,
      category: notices.category,
      audience: notices.audience,
      attachmentKey: notices.attachmentKey,
      pinned: notices.pinned,
      expiresAt: notices.expiresAt,
      publishedBy: notices.publishedBy,
      publishedAt: notices.publishedAt,
      authorName: users.name,
    })
    .from(notices)
    .innerJoin(users, eq(notices.publishedBy, users.id))
    .where(and(eq(notices.societyId, auth.societyId), eq(notices.id, noticeId), isNull(notices.deletedAt)))
    .limit(1);
  if (!n) return c.json({ error: "NOT_FOUND", message: "Notice not found" }, 404);

  const [inv] = await db
    .select({ id: noticeInvitees.id })
    .from(noticeInvitees)
    .where(
      and(
        eq(noticeInvitees.societyId, auth.societyId),
        eq(noticeInvitees.noticeId, noticeId),
        eq(noticeInvitees.userId, auth.sub),
      ),
    )
    .limit(1);
  if (!canViewNotice(n, auth, Boolean(inv))) {
    return c.json({ error: "NOT_FOUND", message: "Notice not found" }, 404);
  }
  return c.json({ notice: n });
});

noticeRoutes.get("/:id/readers", requireRole("chairman", "secretary", "treasurer", "committee"), async (c) => {
  const auth = c.get("auth");
  const noticeId = c.req.param("id");
  const db = drizzle(c.env.DB);

  const [notice] = await db
    .select({ id: notices.id, audience: notices.audience })
    .from(notices)
    .where(and(eq(notices.societyId, auth.societyId), eq(notices.id, noticeId), isNull(notices.deletedAt)))
    .limit(1);

  if (!notice) {
    return c.json({ error: "NOT_FOUND", message: "Notice not found" }, 404);
  }

  const now = nowIso();
  const [members, invRows, reads] = await Promise.all([
    db
      .select({
        userId: users.id,
        name: users.name,
        role: societyMembers.role,
        flatNo: flats.flatNo,
      })
      .from(societyMembers)
      .innerJoin(users, eq(societyMembers.userId, users.id))
      .leftJoin(flats, eq(societyMembers.flatId, flats.id))
      .where(
        and(
          eq(societyMembers.societyId, auth.societyId),
          eq(users.status, "active"),
          or(isNull(societyMembers.validTo), gte(societyMembers.validTo, now)),
        ),
      ),
    notice.audience === "selected"
      ? db
          .select({ userId: noticeInvitees.userId })
          .from(noticeInvitees)
          .where(and(eq(noticeInvitees.societyId, auth.societyId), eq(noticeInvitees.noticeId, noticeId)))
      : Promise.resolve([]),
    db
      .select({ userId: noticeReads.userId, readAt: noticeReads.readAt })
      .from(noticeReads)
      .where(and(eq(noticeReads.societyId, auth.societyId), eq(noticeReads.noticeId, noticeId))),
  ]);

  const selectedSet = new Set(invRows.map((i) => i.userId));
  const seenUsers = new Set<string>();
  const eligibleMembers = members.filter((m) => {
    if (seenUsers.has(m.userId)) return false;
    let ok = true;
    if (notice.audience === "committee") ok = NOTICE_COMMITTEE_ROLES.includes(m.role as Role);
    else if (notice.audience === "selected") ok = selectedSet.has(m.userId);
    else if (notice.audience === "owners") ok = m.role !== "tenant";
    else if (notice.audience === "tenants") ok = m.role === "tenant";
    if (ok) seenUsers.add(m.userId);
    return ok;
  });

  const readMap = new Map(reads.map((r) => [r.userId, r.readAt]));

  const seen: Array<{ userId: string; name: string; role: string; flatNo: string | null; readAt: string }> = [];
  const unseen: Array<{ userId: string; name: string; role: string; flatNo: string | null }> = [];

  for (const m of eligibleMembers) {
    const readAt = readMap.get(m.userId);
    if (readAt) {
      seen.push({ ...m, readAt });
    } else {
      unseen.push(m);
    }
  }

  return c.json({ seen, unseen, totalAudience: eligibleMembers.length });
});

noticeRoutes.post("/", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    title?: string;
    body?: string;
    category?: string;
    audience?: string;
    inviteeUserIds?: string[];
    attachmentKey?: string;
    pinned?: boolean;
    expiresAt?: string | null;
  }>();

  if (!body.title?.trim() || !body.body?.trim()) {
    return c.json({ error: "BAD_REQUEST", message: "title and body are required" }, 400);
  }

  const audience = body.audience ? body.audience.trim() : "all";
  if (!NOTICE_AUDIENCES.has(audience)) {
    return c.json({ error: "BAD_REQUEST", message: "Invalid notice audience" }, 400);
  }

  const db = drizzle(c.env.DB);
  let selectedUserIds: string[] = [];
  if (audience === "selected") {
    const requested = Array.from(
      new Set((body.inviteeUserIds ?? []).map((x) => String(x).trim()).filter(Boolean)),
    );
    if (requested.length === 0) {
      return c.json({ error: "BAD_REQUEST", message: "Select at least 1 member for a selected-members notice" }, 400);
    }
    const validMembers = await db
      .select({ userId: societyMembers.userId })
      .from(societyMembers)
      .innerJoin(users, eq(societyMembers.userId, users.id))
      .where(
        and(
          eq(societyMembers.societyId, auth.societyId),
          inArray(societyMembers.userId, requested),
          eq(users.status, "active"),
        ),
      );
    selectedUserIds = Array.from(new Set(validMembers.map((m) => m.userId)));
    if (selectedUserIds.length === 0) {
      return c.json({ error: "BAD_REQUEST", message: "No valid active members selected" }, 400);
    }
  }

  const attachmentKey =
    body.attachmentKey && body.attachmentKey.startsWith(`societies/${auth.societyId}/`)
      ? body.attachmentKey
      : null;

  let expiresAt: string | null = body.expiresAt?.trim() || null;
  if (body.category === "urgent" && body.expiresAt === undefined) {
    expiresAt = new Date(Date.now() + 330 * 60 * 1000 + 30 * 24 * 3600 * 1000)
      .toISOString()
      .slice(0, 10);
  }

  const id = newId();
  const now = nowIso();
  await db.insert(notices).values({
    id,
    societyId: auth.societyId,
    title: body.title.trim(),
    body: body.body.trim(),
    category: body.category ?? "general",
    audience,
    attachmentKey,
    pinned: Boolean(body.pinned),
    expiresAt,
    publishedBy: auth.sub,
    publishedAt: now,
  });

  if (audience === "selected" && selectedUserIds.length > 0) {
    for (let i = 0; i < selectedUserIds.length; i += 20) {
      await db
        .insert(noticeInvitees)
        .values(
          selectedUserIds.slice(i, i + 20).map((userId) => ({
            id: newId(),
            noticeId: id,
            userId,
            societyId: auth.societyId,
            createdAt: now,
          })),
        )
        .onConflictDoNothing();
    }
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "notice.publish",
    entity: "notice",
    entityId: id,
    diff: {
      title: body.title.trim(),
      category: body.category ?? "general",
      audience,
      inviteeCount: selectedUserIds.length,
    },
  });

  const [created] = await db.select().from(notices).where(eq(notices.id, id)).limit(1);
  const pushPayload = {
    title: body.category === "urgent" ? `Urgent Notice: ${created.title}` : `New Notice: ${created.title}`,
    body: created.body.slice(0, 120),
    url: "/notices",
    tag: `notice-${created.id}`,
  };

  let pushJob: Promise<unknown>;
  if (audience === "committee") {
    const comm = await db
      .select({ userId: societyMembers.userId })
      .from(societyMembers)
      .where(
        and(
          eq(societyMembers.societyId, auth.societyId),
          inArray(societyMembers.role, [...NOTICE_COMMITTEE_ROLES]),
        ),
      );
    const commTargets = Array.from(new Set(comm.map((m) => m.userId))).filter((uid) => uid !== auth.sub);
    pushJob = sendPushToUsers(c.env, auth.societyId, commTargets, pushPayload);
  } else if (audience === "selected") {
    const targets = selectedUserIds.filter((uid) => uid !== auth.sub);
    pushJob = sendPushToUsers(c.env, auth.societyId, targets, pushPayload);
  } else {
    pushJob = sendPushToSociety(c.env, auth.societyId, pushPayload, auth.sub);
  }
  try {
    c.executionCtx.waitUntil(pushJob);
  } catch {
    void pushJob;
  }

  return c.json(
    { notice: { ...created, ...(audience === "selected" ? { inviteeUserIds: selectedUserIds } : {}) } },
    201,
  );
});

noticeRoutes.post("/:id/read", async (c) => {
  const auth = c.get("auth");
  const noticeId = c.req.param("id");
  const db = drizzle(c.env.DB);

  const [notice] = await db
    .select({ id: notices.id, audience: notices.audience, publishedBy: notices.publishedBy })
    .from(notices)
    .where(and(eq(notices.societyId, auth.societyId), eq(notices.id, noticeId), isNull(notices.deletedAt)))
    .limit(1);

  if (!notice) {
    return c.json({ error: "NOT_FOUND", message: "Notice not found" }, 404);
  }
  const [inv] = await db
    .select({ id: noticeInvitees.id })
    .from(noticeInvitees)
    .where(
      and(
        eq(noticeInvitees.societyId, auth.societyId),
        eq(noticeInvitees.noticeId, noticeId),
        eq(noticeInvitees.userId, auth.sub),
      ),
    )
    .limit(1);
  if (!canViewNotice(notice, auth, Boolean(inv))) {
    return c.json({ error: "NOT_FOUND", message: "Notice not found" }, 404);
  }

  await db
    .insert(noticeReads)
    .values({
      societyId: auth.societyId,
      noticeId,
      userId: auth.sub,
      readAt: nowIso(),
    })
    .onConflictDoNothing();

  return c.json({ ok: true });
});

noticeRoutes.patch("/:id", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const noticeId = c.req.param("id");
  const body = await c.req.json<{
    title?: string;
    body?: string;
    category?: string;
    audience?: string;
    inviteeUserIds?: string[];
    attachmentKey?: string | null;
    expiresAt?: string | null;
  }>();

  const db = drizzle(c.env.DB);
  const [existing] = await db
    .select()
    .from(notices)
    .where(and(eq(notices.societyId, auth.societyId), eq(notices.id, noticeId), isNull(notices.deletedAt)))
    .limit(1);

  if (!existing) {
    return c.json({ error: "NOT_FOUND", message: "Notice not found" }, 404);
  }

  const nextAudience = body.audience !== undefined ? body.audience.trim() : existing.audience;
  const isLegacyPreserved =
    (existing.audience === "owners" || existing.audience === "tenants") &&
    nextAudience === existing.audience;
  if (!isLegacyPreserved && !NOTICE_AUDIENCES.has(nextAudience)) {
    return c.json({ error: "BAD_REQUEST", message: "Invalid notice audience" }, 400);
  }

  let selectedUserIds: string[] | null = null;
  if (nextAudience === "selected" && (body.inviteeUserIds !== undefined || body.audience === "selected")) {
    const requested = Array.from(
      new Set((body.inviteeUserIds ?? []).map((x) => String(x).trim()).filter(Boolean)),
    );
    if (requested.length === 0) {
      if (existing.audience !== "selected" || body.inviteeUserIds !== undefined) {
        return c.json({ error: "BAD_REQUEST", message: "Select at least 1 member for a selected-members notice" }, 400);
      }
    } else {
      const validMembers = await db
        .select({ userId: societyMembers.userId })
        .from(societyMembers)
        .innerJoin(users, eq(societyMembers.userId, users.id))
        .where(
          and(
            eq(societyMembers.societyId, auth.societyId),
            inArray(societyMembers.userId, requested),
            eq(users.status, "active"),
          ),
        );
      selectedUserIds = Array.from(new Set(validMembers.map((m) => m.userId)));
      if (selectedUserIds.length === 0) {
        return c.json({ error: "BAD_REQUEST", message: "No valid active members selected" }, 400);
      }
    }
  }

  const updates: Record<string, unknown> = { audience: nextAudience };
  if (body.title !== undefined && body.title.trim()) updates.title = body.title.trim();
  if (body.body !== undefined && body.body.trim()) updates.body = body.body.trim();
  if (body.category !== undefined) updates.category = body.category;
  if (body.expiresAt !== undefined) updates.expiresAt = body.expiresAt?.trim() || null;
  if (body.attachmentKey !== undefined) {
    updates.attachmentKey =
      body.attachmentKey && body.attachmentKey.startsWith(`societies/${auth.societyId}/`)
        ? body.attachmentKey
        : null;
  }

  await db.update(notices).set(updates).where(eq(notices.id, noticeId));

  if (nextAudience === "selected" && selectedUserIds !== null) {
    await db
      .delete(noticeInvitees)
      .where(and(eq(noticeInvitees.societyId, auth.societyId), eq(noticeInvitees.noticeId, noticeId)));
    const now = nowIso();
    for (let i = 0; i < selectedUserIds.length; i += 20) {
      await db
        .insert(noticeInvitees)
        .values(
          selectedUserIds.slice(i, i + 20).map((userId) => ({
            id: newId(),
            noticeId,
            userId,
            societyId: auth.societyId,
            createdAt: now,
          })),
        )
        .onConflictDoNothing();
    }
  } else if (existing.audience === "selected" && nextAudience !== "selected") {
    await db
      .delete(noticeInvitees)
      .where(and(eq(noticeInvitees.societyId, auth.societyId), eq(noticeInvitees.noticeId, noticeId)));
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "notice.update",
    entity: "notice",
    entityId: noticeId,
    diff: {
      title: (updates.title as string) || existing.title,
      audience: nextAudience,
    },
  });
  const [updated] = await db.select().from(notices).where(eq(notices.id, noticeId)).limit(1);
  return c.json({ notice: updated });
});

noticeRoutes.delete("/:id", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const noticeId = c.req.param("id");
  const db = drizzle(c.env.DB);

  const [updated] = await db
    .update(notices)
    .set({ deletedAt: nowIso() })
    .where(and(eq(notices.societyId, auth.societyId), eq(notices.id, noticeId), isNull(notices.deletedAt)))
    .returning({ id: notices.id });

  if (!updated) {
    return c.json({ error: "NOT_FOUND", message: "Notice not found" }, 404);
  }
  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "notice.delete",
    entity: "notice",
    entityId: noticeId,
  });
  return c.json({ ok: true });
});
