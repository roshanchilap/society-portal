import { and, count, desc, eq, gte, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { flats, noticeReads, notices, societyMembers, users } from "../db/schema";
import { writeAuditLog } from "../lib/audit";
import { newId, nowIso } from "../lib/ids";
import { buildPaginationMeta, parsePagination } from "../lib/pagination";
import { sendPushToSociety } from "../lib/webpush";
import { requireAuth, requireRole } from "../middleware/auth";
import { COMMITTEE_ROLES, type AppVariables, type Env } from "../types";

export const noticeRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

noticeRoutes.use("*", requireAuth);

noticeRoutes.get("/", async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const isCommittee = COMMITTEE_ROLES.includes(auth.role);
  const { page, limit, offset } = parsePagination(c, 12, 100, 100);
  const filter = c.req.query("filter")?.trim(); // active | archived | all
  const category = c.req.query("category")?.trim();
  const todayIst = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);

  const conditions: SQL[] = [eq(notices.societyId, auth.societyId), isNull(notices.deletedAt)];
  if (!isCommittee) {
    if (auth.role === "owner") {
      conditions.push(or(eq(notices.audience, "all"), eq(notices.audience, "owners"))!);
    } else if (auth.role === "tenant") {
      conditions.push(or(eq(notices.audience, "all"), eq(notices.audience, "tenants"))!);
    } else {
      conditions.push(eq(notices.audience, "all"));
    }
  }
  if (category && category !== "all") {
    conditions.push(eq(notices.category, category));
  }
  if (filter === "active") {
    conditions.push(or(isNull(notices.expiresAt), gte(notices.expiresAt, todayIst))!);
  } else if (filter === "archived") {
    conditions.push(lt(notices.expiresAt, todayIst));
  }

  const whereClause = and(...conditions);

  const [[countRow], [memberCountRow], rows] = await Promise.all([
    db.select({ total: count() }).from(notices).where(whereClause),
    db
      .select({ total: count() })
      .from(societyMembers)
      .where(eq(societyMembers.societyId, auth.societyId)),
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
        publishedAt: notices.publishedAt,
        authorName: users.name,
      })
      .from(notices)
      .innerJoin(users, eq(notices.publishedBy, users.id))
      .where(whereClause)
      .orderBy(
        desc(sql`CASE WHEN ${notices.pinned} = 1 AND (${notices.expiresAt} IS NULL OR ${notices.expiresAt} >= ${todayIst}) THEN 1 ELSE 0 END`),
        desc(notices.publishedAt),
      )
      .limit(limit)
      .offset(offset),
  ]);

  const totalMembers = Number(memberCountRow?.total ?? 0);
  const pageIds = rows.map((r) => r.id);

  const reads =
    pageIds.length > 0
      ? await db
          .select({ noticeId: noticeReads.noticeId, userId: noticeReads.userId })
          .from(noticeReads)
          .where(and(eq(noticeReads.societyId, auth.societyId), inArray(noticeReads.noticeId, pageIds)))
      : [];

  const readCounts = new Map<string, number>();
  const myReads = new Set<string>();
  for (const r of reads) {
    readCounts.set(r.noticeId, (readCounts.get(r.noticeId) ?? 0) + 1);
    if (r.userId === auth.sub) myReads.add(r.noticeId);
  }

  const mapped = rows.map((n) => {
    const isExpired = Boolean(n.expiresAt && n.expiresAt < todayIst);
    return {
      ...n,
      pinned: n.pinned && !isExpired,
      isExpired,
      readCount: readCounts.get(n.id) ?? 0,
      totalMembers,
      isRead: myReads.has(n.id),
    };
  });

  return c.json({
    notices: mapped,
    pagination: buildPaginationMeta(page, limit, Number(countRow?.total ?? 0)),
  });
});

noticeRoutes.get("/:id/readers", requireRole("chairman", "secretary", "treasurer", "committee"), async (c) => {
  const auth = c.get("auth");
  const noticeId = c.req.param("id");
  const db = drizzle(c.env.DB);

  const [notice] = await db
    .select({ id: notices.id })
    .from(notices)
    .where(and(eq(notices.societyId, auth.societyId), eq(notices.id, noticeId), isNull(notices.deletedAt)))
    .limit(1);

  if (!notice) {
    return c.json({ error: "NOT_FOUND", message: "Notice not found" }, 404);
  }

  const members = await db
    .select({
      userId: users.id,
      name: users.name,
      role: societyMembers.role,
      flatNo: flats.flatNo,
    })
    .from(societyMembers)
    .innerJoin(users, eq(societyMembers.userId, users.id))
    .leftJoin(flats, eq(societyMembers.flatId, flats.id))
    .where(and(eq(societyMembers.societyId, auth.societyId), eq(users.status, "active")));

  const reads = await db
    .select({ userId: noticeReads.userId, readAt: noticeReads.readAt })
    .from(noticeReads)
    .where(and(eq(noticeReads.societyId, auth.societyId), eq(noticeReads.noticeId, noticeId)));

  const readMap = new Map(reads.map((r) => [r.userId, r.readAt]));

  const seen: Array<{ userId: string; name: string; role: string; flatNo: string | null; readAt: string }> = [];
  const unseen: Array<{ userId: string; name: string; role: string; flatNo: string | null }> = [];

  for (const m of members) {
    const readAt = readMap.get(m.userId);
    if (readAt) {
      seen.push({ ...m, readAt });
    } else {
      unseen.push(m);
    }
  }

  return c.json({ seen, unseen });
});

noticeRoutes.post("/", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    title?: string;
    body?: string;
    category?: string;
    audience?: string;
    attachmentKey?: string;
    pinned?: boolean;
    expiresAt?: string | null;
  }>();

  if (!body.title?.trim() || !body.body?.trim()) {
    return c.json({ error: "BAD_REQUEST", message: "title and body are required" }, 400);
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

  const db = drizzle(c.env.DB);
  const id = newId();
  await db.insert(notices).values({
    id,
    societyId: auth.societyId,
    title: body.title.trim(),
    body: body.body.trim(),
    category: body.category ?? "general",
    audience: body.audience ?? "all",
    attachmentKey,
    pinned: Boolean(body.pinned),
    expiresAt,
    publishedBy: auth.sub,
    publishedAt: nowIso(),
  });

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "notice.publish",
    entity: "notice",
    entityId: id,
    diff: { title: body.title.trim(), category: body.category ?? "general" },
  });

  const [created] = await db.select().from(notices).where(eq(notices.id, id)).limit(1);
  const pushJob = sendPushToSociety(
    c.env,
    auth.societyId,
    {
      title: body.category === "urgent" ? `Urgent Notice: ${created.title}` : `New Notice: ${created.title}`,
      body: created.body.slice(0, 120),
      url: "/notices",
      tag: `notice-${created.id}`,
    },
    auth.sub,
  );
  try {
    c.executionCtx.waitUntil(pushJob);
  } catch {
    void pushJob;
  }
  return c.json({ notice: created }, 201);
});

noticeRoutes.post("/:id/read", async (c) => {
  const auth = c.get("auth");
  const noticeId = c.req.param("id");
  const db = drizzle(c.env.DB);

  const [notice] = await db
    .select({ id: notices.id })
    .from(notices)
    .where(and(eq(notices.societyId, auth.societyId), eq(notices.id, noticeId), isNull(notices.deletedAt)))
    .limit(1);

  if (!notice) {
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

  const updates: Record<string, unknown> = {};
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

  if (Object.keys(updates).length > 0) {
    await db.update(notices).set(updates).where(eq(notices.id, noticeId));
    await writeAuditLog(db, {
      societyId: auth.societyId,
      userId: auth.sub,
      action: "notice.update",
      entity: "notice",
      entityId: noticeId,
      diff: { title: (updates.title as string) || existing.title },
    });
  }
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
