import { and, count, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { meetings, users } from "../db/schema";
import { writeAuditLog } from "../lib/audit";
import { newId, nowIso } from "../lib/ids";
import { buildPaginationMeta, parsePagination } from "../lib/pagination";
import { sendPushToSociety } from "../lib/webpush";
import { requireAuth, requireRole } from "../middleware/auth";
import { COMMITTEE_ROLES, type AppVariables, type Env } from "../types";

export const meetingRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

meetingRoutes.use("*", requireAuth);

meetingRoutes.get("/", async (c) => {
  const auth = c.get("auth");
  if (auth.role === "tenant") {
    return c.json(
      { error: "FORBIDDEN", message: "Meetings & minutes are only accessible to society members and committee." },
      403,
    );
  }
  const db = drizzle(c.env.DB);
  const { page, limit, offset } = parsePagination(c, 15, 100, 100);

  const [[countRow], rows] = await Promise.all([
    db.select({ total: count() }).from(meetings).where(eq(meetings.societyId, auth.societyId)),
    db
      .select({
        id: meetings.id,
        title: meetings.title,
        meetingType: meetings.meetingType,
        meetingDate: meetings.meetingDate,
        location: meetings.location,
        status: meetings.status,
        agenda: meetings.agenda,
        minutes: meetings.minutes,
        resolutions: meetings.resolutions,
        attendeesCount: meetings.attendeesCount,
        attachmentKey: meetings.attachmentKey,
        createdByName: users.name,
        createdAt: meetings.createdAt,
        updatedAt: meetings.updatedAt,
      })
      .from(meetings)
      .innerJoin(users, eq(meetings.createdBy, users.id))
      .where(eq(meetings.societyId, auth.societyId))
      .orderBy(desc(meetings.meetingDate), desc(meetings.createdAt))
      .limit(limit)
      .offset(offset),
  ]);

  return c.json({
    meetings: rows,
    pagination: buildPaginationMeta(page, limit, Number(countRow?.total ?? 0)),
  });
});

meetingRoutes.post("/", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    title?: string;
    meetingType?: "agm" | "sgm" | "committee";
    meetingDate?: string;
    location?: string;
    status?: "scheduled" | "completed" | "cancelled";
    agenda?: string;
    minutes?: string;
    resolutions?: string;
    attendeesCount?: number;
    attachmentKey?: string | null;
  }>();

  const title = body.title?.trim();
  const meetingDate = body.meetingDate?.trim();
  if (!title || !meetingDate) {
    return c.json({ error: "BAD_REQUEST", message: "title and meetingDate are required" }, 400);
  }

  const attachmentKey =
    body.attachmentKey && body.attachmentKey.startsWith(`societies/${auth.societyId}/`)
      ? body.attachmentKey
      : null;

  const db = drizzle(c.env.DB);
  const id = newId();
  const now = nowIso();
  const meetingType = body.meetingType ?? "agm";

  await db.insert(meetings).values({
    id,
    societyId: auth.societyId,
    title,
    meetingType,
    meetingDate,
    location: body.location?.trim() || "Society Clubhouse",
    status: body.status ?? "scheduled",
    agenda: body.agenda?.trim() || "",
    minutes: body.minutes?.trim() || "",
    resolutions: body.resolutions?.trim() || "",
    attendeesCount: Number(body.attendeesCount ?? 0),
    attachmentKey,
    createdBy: auth.sub,
    createdAt: now,
    updatedAt: now,
  });

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "meeting.create",
    entity: "meeting",
    entityId: id,
    diff: { title, meetingDate },
  });

  const [created] = await db.select().from(meetings).where(eq(meetings.id, id)).limit(1);

  const pushJob = sendPushToSociety(
    c.env,
    auth.societyId,
    {
      title: `${meetingType.toUpperCase()} Meeting: ${title}`,
      body: `${meetingDate} · ${created.location}`,
      url: "/meetings",
      tag: `meeting-${id}`,
    },
    auth.sub,
  );
  try {
    c.executionCtx.waitUntil(pushJob);
  } catch {
    void pushJob;
  }

  return c.json({ meeting: created }, 201);
});

meetingRoutes.patch("/:id", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<{
    title?: string;
    meetingType?: "agm" | "sgm" | "committee";
    meetingDate?: string;
    location?: string;
    status?: "scheduled" | "completed" | "cancelled";
    agenda?: string;
    minutes?: string;
    resolutions?: string;
    attendeesCount?: number;
    attachmentKey?: string | null;
  }>();

  const db = drizzle(c.env.DB);
  const [existing] = await db
    .select()
    .from(meetings)
    .where(and(eq(meetings.societyId, auth.societyId), eq(meetings.id, id)))
    .limit(1);

  if (!existing) {
    return c.json({ error: "NOT_FOUND", message: "Meeting not found" }, 404);
  }

  const updates: Record<string, unknown> = { updatedAt: nowIso() };
  if (body.title !== undefined && body.title.trim()) updates.title = body.title.trim();
  if (body.meetingType !== undefined) updates.meetingType = body.meetingType;
  if (body.meetingDate !== undefined && body.meetingDate.trim()) {
    updates.meetingDate = body.meetingDate.trim();
  }
  if (body.location !== undefined) updates.location = body.location.trim();
  if (body.status !== undefined) updates.status = body.status;
  if (body.agenda !== undefined) updates.agenda = body.agenda.trim();
  if (body.minutes !== undefined) updates.minutes = body.minutes.trim();
  if (body.resolutions !== undefined) updates.resolutions = body.resolutions.trim();
  if (body.attendeesCount !== undefined) {
    updates.attendeesCount = Math.max(0, Number(body.attendeesCount || 0));
  }
  if (body.attachmentKey !== undefined) {
    updates.attachmentKey =
      body.attachmentKey && body.attachmentKey.startsWith(`societies/${auth.societyId}/`)
        ? body.attachmentKey
        : null;
  }

  await db.update(meetings).set(updates).where(eq(meetings.id, id));
  const [updated] = await db.select().from(meetings).where(eq(meetings.id, id)).limit(1);

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "meeting.update",
    entity: "meeting",
    entityId: id,
    diff: { actorRole: auth.role, title: updated.title, status: updated.status },
  });

  return c.json({ meeting: updated });
});

meetingRoutes.delete("/:id", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const db = drizzle(c.env.DB);
  const [deleted] = await db
    .delete(meetings)
    .where(and(eq(meetings.societyId, auth.societyId), eq(meetings.id, id)))
    .returning({ id: meetings.id, title: meetings.title });

  if (deleted) {
    await writeAuditLog(db, {
      societyId: auth.societyId,
      userId: auth.sub,
      action: "meeting.delete",
      entity: "meeting",
      entityId: id,
      diff: { title: deleted.title },
    });
  }

  if (!deleted) {
    return c.json({ error: "NOT_FOUND", message: "Meeting not found" }, 404);
  }
  return c.json({ ok: true });
});
