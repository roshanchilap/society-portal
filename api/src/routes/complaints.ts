import { and, count, desc, eq, inArray, isNull, like, or, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { complaintReads, complaints, complaintUpdates, flats, societyMembers, users } from "../db/schema";
import { writeAuditLog } from "../lib/audit";
import { newId, nowIso } from "../lib/ids";
import { buildPaginationMeta, parsePagination } from "../lib/pagination";
import { sendPushToCommittee, sendPushToUsers } from "../lib/webpush";
import { requireAuth } from "../middleware/auth";
import { COMMITTEE_ROLES, type AppVariables, type Env } from "../types";

export const complaintRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

complaintRoutes.use("*", requireAuth);

complaintRoutes.get("/", async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const isCommittee = COMMITTEE_ROLES.includes(auth.role);
  const { page, limit, offset } = parsePagination(c, 12, 100, 100);
  const status = c.req.query("status")?.trim();
  const q = c.req.query("q")?.trim();

  const conditions: SQL[] = [eq(complaints.societyId, auth.societyId)];
  if (!isCommittee) {
    if (auth.role === "tenant") {
      conditions.push(eq(complaints.createdBy, auth.sub));
    } else {
      conditions.push(
        auth.flatId
          ? or(eq(complaints.createdBy, auth.sub), eq(complaints.flatId, auth.flatId))!
          : eq(complaints.createdBy, auth.sub),
      );
    }
  }
  if (status && status !== "all") {
    conditions.push(eq(complaints.status, status));
  }
  if (q) {
    const pattern = `%${q}%`;
    conditions.push(
      or(like(complaints.title, pattern), like(complaints.description, pattern), like(flats.flatNo, pattern))!,
    );
  }

  const whereClause = and(...conditions);

  const [[countRow], rows] = await Promise.all([
    db
      .select({ total: count() })
      .from(complaints)
      .leftJoin(flats, eq(complaints.flatId, flats.id))
      .where(whereClause),
    db
      .select({
        id: complaints.id,
        flatId: complaints.flatId,
        flatNo: flats.flatNo,
        category: complaints.category,
        title: complaints.title,
        description: complaints.description,
        photoKey: complaints.photoKey,
        status: complaints.status,
        createdBy: complaints.createdBy,
        createdAt: complaints.createdAt,
        updatedAt: complaints.updatedAt,
      })
      .from(complaints)
      .leftJoin(flats, eq(complaints.flatId, flats.id))
      .where(whereClause)
      .orderBy(desc(complaints.updatedAt))
      .limit(limit)
      .offset(offset),
  ]);

  const pageIds = rows.map((r) => r.id);
  const reads =
    pageIds.length > 0
      ? await db
          .select({ complaintId: complaintReads.complaintId })
          .from(complaintReads)
          .where(and(eq(complaintReads.societyId, auth.societyId), inArray(complaintReads.complaintId, pageIds)))
      : [];
  const readCounts = new Map<string, number>();
  for (const r of reads) {
    readCounts.set(r.complaintId, (readCounts.get(r.complaintId) ?? 0) + 1);
  }

  return c.json({
    complaints: rows.map((r) => ({ ...r, readCount: readCounts.get(r.id) ?? 0 })),
    pagination: buildPaginationMeta(page, limit, Number(countRow?.total ?? 0)),
  });
});

complaintRoutes.post("/", async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    title?: string;
    description?: string;
    category?: string;
    flatId?: string | null;
    photoKey?: string;
  }>();

  if (!body.title?.trim() || !body.description?.trim()) {
    return c.json({ error: "BAD_REQUEST", message: "title and description are required" }, 400);
  }

  const db = drizzle(c.env.DB);
  const isCommittee = COMMITTEE_ROLES.includes(auth.role);
  let targetFlatId = auth.flatId;

  if (isCommittee && body.flatId !== undefined) {
    if (body.flatId === null || body.flatId === "") {
      targetFlatId = null;
    } else {
      const [flat] = await db
        .select({ id: flats.id })
        .from(flats)
        .where(
          and(
            eq(flats.societyId, auth.societyId),
            eq(flats.id, body.flatId),
            isNull(flats.deletedAt),
          ),
        )
        .limit(1);
      if (!flat) {
        return c.json({ error: "NOT_FOUND", message: "Flat not found" }, 404);
      }
      targetFlatId = flat.id;
    }
  }

  const photoKey =
    body.photoKey && body.photoKey.startsWith(`societies/${auth.societyId}/`)
      ? body.photoKey
      : null;

  const id = newId();
  const now = nowIso();
  await db.insert(complaints).values({
    id,
    societyId: auth.societyId,
    flatId: targetFlatId,
    category: body.category ?? "general",
    title: body.title.trim(),
    description: body.description.trim(),
    photoKey,
    status: "open",
    createdBy: auth.sub,
    createdAt: now,
    updatedAt: now,
  });

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "complaint.create",
    entity: "complaint",
    entityId: id,
    diff: { title: body.title.trim(), flatId: targetFlatId },
  });

  const [created] = await db.select().from(complaints).where(eq(complaints.id, id)).limit(1);
  const pushJob = sendPushToCommittee(
    c.env,
    auth.societyId,
    {
      title: `New Complaint: ${created.title}`,
      body: created.description.slice(0, 100),
      url: "/complaints",
      tag: `comp-${created.id}`,
    },
    auth.sub,
  );
  try {
    c.executionCtx.waitUntil(pushJob);
  } catch {
    void pushJob;
  }
  return c.json({ complaint: created }, 201);
});

complaintRoutes.get("/:id/updates", async (c) => {
  const auth = c.get("auth");
  const complaintId = c.req.param("id");
  const db = drizzle(c.env.DB);

  const [complaint] = await db
    .select()
    .from(complaints)
    .where(and(eq(complaints.societyId, auth.societyId), eq(complaints.id, complaintId)))
    .limit(1);

  const isCommittee = COMMITTEE_ROLES.includes(auth.role);
  const allowed =
    complaint &&
    (isCommittee ||
      complaint.createdBy === auth.sub ||
      (auth.role !== "tenant" && auth.flatId && complaint.flatId === auth.flatId));

  if (!allowed) {
    return c.json({ error: "NOT_FOUND", message: "Complaint not found" }, 404);
  }

  // Record that this user has viewed the complaint
  await db
    .insert(complaintReads)
    .values({
      societyId: auth.societyId,
      complaintId,
      userId: auth.sub,
      readAt: nowIso(),
    })
    .onConflictDoNothing();

  const updates = await db
    .select({
      id: complaintUpdates.id,
      note: complaintUpdates.note,
      statusChange: complaintUpdates.statusChange,
      createdAt: complaintUpdates.createdAt,
      userId: complaintUpdates.userId,
      userName: users.name,
    })
    .from(complaintUpdates)
    .innerJoin(users, eq(complaintUpdates.userId, users.id))
    .where(
      and(
        eq(complaintUpdates.societyId, auth.societyId),
        eq(complaintUpdates.complaintId, complaintId),
      ),
    )
    .orderBy(complaintUpdates.createdAt);

  const readRows = await db
    .select({
      userId: users.id,
      name: users.name,
      role: societyMembers.role,
      readAt: complaintReads.readAt,
    })
    .from(complaintReads)
    .innerJoin(users, eq(complaintReads.userId, users.id))
    .innerJoin(
      societyMembers,
      and(
        eq(societyMembers.societyId, auth.societyId),
        eq(societyMembers.userId, users.id),
      ),
    )
    .where(
      and(
        eq(complaintReads.societyId, auth.societyId),
        eq(complaintReads.complaintId, complaintId),
      ),
    );

  const seenIds = new Set(readRows.map((r) => r.userId));

  // Unseen = committee members + complaint creator who haven't viewed yet
  const relevantMembers = await db
    .select({
      userId: users.id,
      name: users.name,
      role: societyMembers.role,
    })
    .from(societyMembers)
    .innerJoin(users, eq(societyMembers.userId, users.id))
    .where(
      and(
        eq(societyMembers.societyId, auth.societyId),
        or(
          inArray(societyMembers.role, [...COMMITTEE_ROLES]),
          eq(users.id, complaint.createdBy),
        ),
      ),
    );

  const unseen = relevantMembers.filter((m) => !seenIds.has(m.userId));

  return c.json({ updates, seen: readRows, unseen });
});

complaintRoutes.patch("/:id", async (c) => {
  const auth = c.get("auth");
  const complaintId = c.req.param("id");
  const body = await c.req.json<{
    title?: string;
    description?: string;
    flatId?: string | null;
    photoKey?: string | null;
  }>();

  const db = drizzle(c.env.DB);
  const [existing] = await db
    .select()
    .from(complaints)
    .where(and(eq(complaints.societyId, auth.societyId), eq(complaints.id, complaintId)))
    .limit(1);

  const isCommittee = COMMITTEE_ROLES.includes(auth.role);
  const allowed =
    existing &&
    (isCommittee ||
      existing.createdBy === auth.sub ||
      (auth.flatId && existing.flatId === auth.flatId));

  if (!allowed) {
    return c.json({ error: "NOT_FOUND", message: "Complaint not found" }, 404);
  }
  if (!isCommittee && existing.status === "closed") {
    return c.json({ error: "CONFLICT", message: "Closed complaints cannot be edited" }, 409);
  }

  const updates: Record<string, unknown> = { updatedAt: nowIso() };
  if (body.title !== undefined && body.title.trim()) updates.title = body.title.trim();
  if (body.description !== undefined && body.description.trim()) {
    updates.description = body.description.trim();
  }
  if (body.photoKey !== undefined) {
    updates.photoKey =
      body.photoKey && body.photoKey.startsWith(`societies/${auth.societyId}/`)
        ? body.photoKey
        : null;
  }
  if (isCommittee && body.flatId !== undefined) {
    updates.flatId = body.flatId || null;
  }

  await db.update(complaints).set(updates).where(eq(complaints.id, complaintId));
  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "complaint.update",
    entity: "complaint",
    entityId: complaintId,
    diff: { title: (updates.title as string) || existing.title },
  });
  const [updated] = await db
    .select()
    .from(complaints)
    .where(eq(complaints.id, complaintId))
    .limit(1);
  return c.json({ complaint: updated });
});

complaintRoutes.post("/:id/updates", async (c) => {
  const auth = c.get("auth");
  const complaintId = c.req.param("id");
  const body = await c.req.json<{ note?: string; status?: string }>();
  const rawNote = body.note?.trim() || "";
  const isCommittee = COMMITTEE_ROLES.includes(auth.role);
  const nextStatus =
    body.status && (isCommittee || body.status === "closed") ? body.status : null;

  if (!rawNote && !nextStatus) {
    return c.json({ error: "BAD_REQUEST", message: "note or status is required" }, 400);
  }

  const db = drizzle(c.env.DB);
  const [complaint] = await db
    .select()
    .from(complaints)
    .where(and(eq(complaints.societyId, auth.societyId), eq(complaints.id, complaintId)))
    .limit(1);

  const allowed =
    complaint &&
    (isCommittee ||
      complaint.createdBy === auth.sub ||
      (auth.flatId && complaint.flatId === auth.flatId));

  if (!allowed) {
    return c.json({ error: "NOT_FOUND", message: "Complaint not found" }, 404);
  }
  if (complaint.status === "closed" && nextStatus !== "open") {
    return c.json(
      { error: "CONFLICT", message: "Closed complaints are locked. Reopen the complaint first to reply." },
      409,
    );
  }

  const note = rawNote || `Status updated to ${nextStatus!.replace(/_/g, " ")}`;
  const now = nowIso();
  await db.batch([
    db.insert(complaintUpdates).values({
      id: newId(),
      societyId: auth.societyId,
      complaintId,
      userId: auth.sub,
      note,
      statusChange: nextStatus,
      createdAt: now,
    }),
    db
      .update(complaints)
      .set({ status: nextStatus ?? complaint.status, updatedAt: now })
      .where(eq(complaints.id, complaintId)),
  ]);
  if (nextStatus) {
    await writeAuditLog(db, {
      societyId: auth.societyId,
      userId: auth.sub,
      action: "complaint.status",
      entity: "complaint",
      entityId: complaintId,
      diff: { title: complaint.title, status: nextStatus },
    });
  } else if (rawNote) {
    await writeAuditLog(db, {
      societyId: auth.societyId,
      userId: auth.sub,
      action: "complaint.reply",
      entity: "complaint",
      entityId: complaintId,
      diff: { title: complaint.title },
    });
  }
  const pushJob = isCommittee
    ? complaint.createdBy !== auth.sub
      ? sendPushToUsers(c.env, auth.societyId, [complaint.createdBy], {
          title: `Complaint Update: ${complaint.title}`,
          body: note.slice(0, 100),
          url: "/complaints",
          tag: `comp-upd-${complaintId}`,
        })
      : Promise.resolve()
    : sendPushToCommittee(
        c.env,
        auth.societyId,
        {
          title: `Complaint Reply: ${complaint.title}`,
          body: note.slice(0, 100),
          url: "/complaints",
          tag: `comp-upd-${complaintId}`,
        },
        auth.sub,
      );
  try {
    c.executionCtx.waitUntil(pushJob);
  } catch {
    void pushJob;
  }
  return c.json({ ok: true }, 201);
});

complaintRoutes.delete("/:id", async (c) => {
  const auth = c.get("auth");
  const complaintId = c.req.param("id");
  const db = drizzle(c.env.DB);

  const [complaint] = await db
    .select()
    .from(complaints)
    .where(and(eq(complaints.societyId, auth.societyId), eq(complaints.id, complaintId)))
    .limit(1);

  if (!complaint) {
    return c.json({ error: "NOT_FOUND", message: "Complaint not found" }, 404);
  }

  const isCommittee = COMMITTEE_ROLES.includes(auth.role);
  const canDelete = isCommittee || complaint.createdBy === auth.sub;
  if (!canDelete) {
    return c.json(
      { error: "FORBIDDEN", message: "Only committee or the creator can delete this complaint" },
      403,
    );
  }

  await db.batch([
    db.delete(complaintUpdates).where(eq(complaintUpdates.complaintId, complaintId)),
    db.delete(complaintReads).where(eq(complaintReads.complaintId, complaintId)),
    db.delete(complaints).where(eq(complaints.id, complaintId)),
  ]);

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "complaint.delete",
    entity: "complaint",
    entityId: complaintId,
    diff: { title: complaint.title },
  });

  return c.json({ ok: true });
});
