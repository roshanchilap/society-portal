import { and, desc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { flats, meetingInvitees, meetings, societyMembers, users } from "../db/schema";
import { writeAuditLog } from "../lib/audit";
import { newId, nowIso } from "../lib/ids";
import { buildPaginationMeta, parsePagination } from "../lib/pagination";
import { sendPushToUsers } from "../lib/webpush";
import { requireAuth, requireRole } from "../middleware/auth";
import type { AppVariables, Env, Role } from "../types";

export const meetingRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

const MEETING_AUDIENCES = new Set(["all", "committee", "selected"]);
const MEETING_COMMITTEE_ROLES: readonly Role[] = [
  "chairman",
  "treasurer",
  "secretary",
  "committee",
];

type MeetingAudience = "all" | "committee" | "selected";

function isCommitteeViewer(role: Role): boolean {
  return MEETING_COMMITTEE_ROLES.includes(role);
}

function isMeetingManager(role: Role): boolean {
  return role === "chairman" || role === "secretary";
}

function canViewFullMeeting(
  meeting: { audience: string; createdBy: string },
  auth: { sub: string; role: Role },
  isInvited: boolean,
): boolean {
  if (auth.role === "tenant") return false;
  if (meeting.audience === "all") return true;
  if (meeting.audience === "committee") {
    return isCommitteeViewer(auth.role);
  }
  // selected
  return isInvited || meeting.createdBy === auth.sub || isMeetingManager(auth.role);
}

function isInviteeForMeeting(
  meeting: { audience: string },
  auth: { role: Role },
  isInvited: boolean,
): boolean {
  if (auth.role === "tenant") return false;
  if (meeting.audience === "all") return true;
  if (meeting.audience === "committee") return isCommitteeViewer(auth.role);
  return isInvited;
}

meetingRoutes.use("*", requireAuth);

/** Active society members list for Selected-members picker (Chairman/Secretary only) */
meetingRoutes.get("/members", requireRole("chairman", "secretary"), async (c) => {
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
        sql`${societyMembers.role} != 'tenant'`,
        or(isNull(societyMembers.validTo), gte(societyMembers.validTo, now)),
      ),
    )
    .orderBy(flats.flatNo, users.name);

  const byUser = new Map<string, { userId: string; name: string; role: string; flatNo: string | null }>();
  for (const r of rows) {
    if (!byUser.has(r.userId)) {
      byUser.set(r.userId, r);
    }
  }

  return c.json({ members: Array.from(byUser.values()) });
});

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

  const now = nowIso();
  const [allRows, myInviteRows, allInviteCounts, activeMembers] = await Promise.all([
    db
      .select({
        id: meetings.id,
        title: meetings.title,
        meetingType: meetings.meetingType,
        meetingDate: meetings.meetingDate,
        meetingTime: meetings.meetingTime,
        location: meetings.location,
        status: meetings.status,
        agenda: meetings.agenda,
        minutes: meetings.minutes,
        resolutions: meetings.resolutions,
        attendeesCount: meetings.attendeesCount,
        audience: meetings.audience,
        publishMinutesToAll: meetings.publishMinutesToAll,
        attachmentKey: meetings.attachmentKey,
        createdBy: meetings.createdBy,
        createdByName: users.name,
        createdAt: meetings.createdAt,
        updatedAt: meetings.updatedAt,
      })
      .from(meetings)
      .innerJoin(users, eq(meetings.createdBy, users.id))
      .where(eq(meetings.societyId, auth.societyId))
      .orderBy(desc(meetings.meetingDate), desc(meetings.createdAt)),
    db
      .select({
        meetingId: meetingInvitees.meetingId,
        rsvpStatus: meetingInvitees.rsvpStatus,
        seenAt: meetingInvitees.seenAt,
      })
      .from(meetingInvitees)
      .where(and(eq(meetingInvitees.societyId, auth.societyId), eq(meetingInvitees.userId, auth.sub))),
    db
      .select({
        meetingId: meetingInvitees.meetingId,
        userId: meetingInvitees.userId,
        rsvpStatus: meetingInvitees.rsvpStatus,
        seenAt: meetingInvitees.seenAt,
      })
      .from(meetingInvitees)
      .where(eq(meetingInvitees.societyId, auth.societyId)),
    db
      .select({ userId: societyMembers.userId, role: societyMembers.role })
      .from(societyMembers)
      .innerJoin(users, eq(societyMembers.userId, users.id))
      .where(
        and(
          eq(societyMembers.societyId, auth.societyId),
          eq(users.status, "active"),
          sql`${societyMembers.role} != 'tenant'`,
          or(isNull(societyMembers.validTo), gte(societyMembers.validTo, now)),
        ),
      ),
  ]);

  const allEligibleSet = new Set(activeMembers.map((m) => m.userId));
  const commEligibleSet = new Set(
    activeMembers
      .filter((m) => MEETING_COMMITTEE_ROLES.includes(m.role as Role))
      .map((m) => m.userId),
  );

  const myInviteMap = new Map(myInviteRows.map((i) => [i.meetingId, i]));
  const inviteeIdsByMeeting = new Map<string, string[]>();
  const rsvpCountsByMeeting = new Map<string, { attending: number; notAttending: number; seen: number }>();
  for (const row of allInviteCounts) {
    const list = inviteeIdsByMeeting.get(row.meetingId) ?? [];
    list.push(row.userId);
    inviteeIdsByMeeting.set(row.meetingId, list);
    const counts = rsvpCountsByMeeting.get(row.meetingId) ?? { attending: 0, notAttending: 0, seen: 0 };
    if (row.rsvpStatus === "attending") counts.attending++;
    if (row.rsvpStatus === "not_attending") counts.notAttending++;
    if (row.seenAt) counts.seen++;
    rsvpCountsByMeeting.set(row.meetingId, counts);
  }

  const visible = allRows
    .map((m) => {
      const myInv = myInviteMap.get(m.id);
      const isInvited = Boolean(myInv);
      const fullAccess = canViewFullMeeting(m, auth, isInvited);
      const canSeePublishedMinutes =
        Boolean(m.publishMinutesToAll) &&
        m.status === "completed" &&
        Boolean((m.minutes || "").trim());
      if (!fullAccess && !canSeePublishedMinutes) return null;

      const isManager = m.createdBy === auth.sub || isMeetingManager(auth.role);
      const counts = rsvpCountsByMeeting.get(m.id) ?? { attending: 0, notAttending: 0, seen: 0 };
      const inviteeUserIds =
        isManager && m.audience === "selected" ? inviteeIdsByMeeting.get(m.id) ?? [] : undefined;
      const eligibleTotal =
        m.audience === "selected"
          ? (inviteeIdsByMeeting.get(m.id)?.length ?? 0)
          : m.audience === "committee"
            ? commEligibleSet.size
            : allEligibleSet.size;

      if (!fullAccess) {
        // Minutes published to all members, but meeting invite/agenda/location/RSVP remain restricted
        return {
          id: m.id,
          title: m.title,
          meetingType: m.meetingType,
          meetingDate: m.meetingDate,
          meetingTime: m.meetingTime,
          location: "",
          status: m.status,
          agenda: "",
          minutes: m.minutes,
          resolutions: m.resolutions,
          attendeesCount: m.attendeesCount,
          audience: m.audience,
          publishMinutesToAll: true,
          minutesOnly: true,
          attachmentKey: null,
          createdByName: m.createdByName,
          createdAt: m.createdAt,
          updatedAt: m.updatedAt,
          canRsvp: false,
          canViewResponses: false,
          myRsvp: null,
          mySeenAt: null,
        };
      }

      return {
        ...m,
        minutesOnly: false,
        canRsvp: isInviteeForMeeting(m, auth, isInvited),
        canViewResponses: isManager,
        myRsvp: myInv?.rsvpStatus ?? null,
        mySeenAt: myInv?.seenAt ?? null,
        inviteeCount: eligibleTotal,
        ...(isManager ? { responseSummary: { ...counts, total: eligibleTotal } } : {}),
        ...(inviteeUserIds !== undefined ? { inviteeUserIds } : {}),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const paged = visible.slice(offset, offset + limit);
  return c.json({
    meetings: paged,
    pagination: buildPaginationMeta(page, limit, visible.length),
  });
});

meetingRoutes.get("/:id", async (c) => {
  const auth = c.get("auth");
  if (auth.role === "tenant") {
    return c.json(
      { error: "FORBIDDEN", message: "Meetings & minutes are only accessible to society members and committee." },
      403,
    );
  }
  const id = c.req.param("id");
  const db = drizzle(c.env.DB);
  const [m] = await db
    .select({
      id: meetings.id,
      title: meetings.title,
      meetingType: meetings.meetingType,
      meetingDate: meetings.meetingDate,
      meetingTime: meetings.meetingTime,
      location: meetings.location,
      status: meetings.status,
      agenda: meetings.agenda,
      minutes: meetings.minutes,
      resolutions: meetings.resolutions,
      attendeesCount: meetings.attendeesCount,
      audience: meetings.audience,
      publishMinutesToAll: meetings.publishMinutesToAll,
      attachmentKey: meetings.attachmentKey,
      createdBy: meetings.createdBy,
      createdByName: users.name,
      createdAt: meetings.createdAt,
      updatedAt: meetings.updatedAt,
    })
    .from(meetings)
    .innerJoin(users, eq(meetings.createdBy, users.id))
    .where(and(eq(meetings.societyId, auth.societyId), eq(meetings.id, id)))
    .limit(1);

  if (!m) {
    return c.json({ error: "NOT_FOUND", message: "Meeting not found" }, 404);
  }

  const [myInv] = await db
    .select({ rsvpStatus: meetingInvitees.rsvpStatus, seenAt: meetingInvitees.seenAt })
    .from(meetingInvitees)
    .where(
      and(
        eq(meetingInvitees.societyId, auth.societyId),
        eq(meetingInvitees.meetingId, id),
        eq(meetingInvitees.userId, auth.sub),
      ),
    )
    .limit(1);

  const isInvited = Boolean(myInv);
  const fullAccess = canViewFullMeeting(m, auth, isInvited);
  const canSeePublishedMinutes =
    Boolean(m.publishMinutesToAll) &&
    m.status === "completed" &&
    Boolean((m.minutes || "").trim());
  if (!fullAccess && !canSeePublishedMinutes) {
    return c.json({ error: "NOT_FOUND", message: "Meeting not found" }, 404);
  }

  if (!fullAccess) {
    return c.json({
      meeting: {
        id: m.id,
        title: m.title,
        meetingType: m.meetingType,
        meetingDate: m.meetingDate,
        meetingTime: m.meetingTime,
        location: "",
        status: m.status,
        agenda: "",
        minutes: m.minutes,
        resolutions: m.resolutions,
        attendeesCount: m.attendeesCount,
        audience: m.audience,
        publishMinutesToAll: true,
        minutesOnly: true,
        attachmentKey: null,
        createdByName: m.createdByName,
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
        canRsvp: false,
        canViewResponses: false,
        myRsvp: null,
        mySeenAt: null,
      },
    });
  }

  const isManager = m.createdBy === auth.sub || isMeetingManager(auth.role);
  let inviteeUserIds: string[] | undefined;
  if (isManager && m.audience === "selected") {
    const invRows = await db
      .select({ userId: meetingInvitees.userId })
      .from(meetingInvitees)
      .where(and(eq(meetingInvitees.societyId, auth.societyId), eq(meetingInvitees.meetingId, id)));
    inviteeUserIds = invRows.map((r) => r.userId);
  }

  return c.json({
    meeting: {
      ...m,
      minutesOnly: false,
      canRsvp: isInviteeForMeeting(m, auth, isInvited),
      canViewResponses: isManager,
      myRsvp: myInv?.rsvpStatus ?? null,
      mySeenAt: myInv?.seenAt ?? null,
      ...(inviteeUserIds ? { inviteeUserIds } : {}),
    },
  });
});

meetingRoutes.post("/", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    title?: string;
    meetingType?: "agm" | "sgm" | "committee";
    meetingDate?: string;
    meetingTime?: string | null;
    location?: string;
    status?: "scheduled" | "completed" | "cancelled";
    agenda?: string;
    minutes?: string;
    resolutions?: string;
    attendeesCount?: number;
    audience?: MeetingAudience;
    inviteeUserIds?: string[];
    publishMinutesToAll?: boolean;
    attachmentKey?: string | null;
  }>();

  const title = body.title?.trim();
  const meetingDate = body.meetingDate?.trim();
  if (!title || !meetingDate) {
    return c.json({ error: "BAD_REQUEST", message: "title and meetingDate are required" }, 400);
  }
  let meetingTime: string | null = null;
  if (body.meetingTime !== undefined && body.meetingTime !== null && String(body.meetingTime).trim() !== "") {
    const trimmedTime = String(body.meetingTime).trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(trimmedTime)) {
      return c.json({ error: "BAD_REQUEST", message: "meetingTime must be HH:MM (24-hour)" }, 400);
    }
    meetingTime = trimmedTime;
  }

  const meetingType = body.meetingType ?? "agm";
  const audience: MeetingAudience = body.audience
    ? (MEETING_AUDIENCES.has(body.audience) ? body.audience : (null as unknown as MeetingAudience))
    : meetingType === "committee"
      ? "committee"
      : "all";
  if (!audience) {
    return c.json({ error: "BAD_REQUEST", message: "Invalid audience" }, 400);
  }

  const db = drizzle(c.env.DB);
  let selectedUserIds: string[] = [];
  if (audience === "selected") {
    const requested = Array.from(
      new Set((body.inviteeUserIds ?? []).map((x) => String(x).trim()).filter(Boolean)),
    );
    if (requested.length === 0) {
      return c.json(
        { error: "BAD_REQUEST", message: "Select at least 1 member for a selected-members meeting" },
        400,
      );
    }
    const validMembers = await db
      .select({ userId: societyMembers.userId, role: societyMembers.role })
      .from(societyMembers)
      .innerJoin(users, eq(societyMembers.userId, users.id))
      .where(
        and(
          eq(societyMembers.societyId, auth.societyId),
          inArray(societyMembers.userId, requested),
          eq(users.status, "active"),
        ),
      );
    const hasTenant = validMembers.some((m) => m.role === "tenant");
    if (hasTenant) {
      return c.json(
        { error: "BAD_REQUEST", message: "Tenants cannot be invited to meetings." },
        400,
      );
    }
    selectedUserIds = Array.from(new Set(validMembers.map((m) => m.userId)));
    if (selectedUserIds.length === 0) {
      return c.json(
        { error: "BAD_REQUEST", message: "No valid active members selected" },
        400,
      );
    }
  }

  const attachmentKey =
    body.attachmentKey && body.attachmentKey.startsWith(`societies/${auth.societyId}/`)
      ? body.attachmentKey
      : null;

  const id = newId();
  const now = nowIso();
  const createStatus = body.status ?? "scheduled";
  const createMinutes = body.minutes?.trim() || "";
  if (body.publishMinutesToAll && audience !== "all" && (createStatus !== "completed" || !createMinutes)) {
    return c.json(
      { error: "BAD_REQUEST", message: "Minutes can only be published to all after the meeting is Completed with minutes written." },
      400,
    );
  }
  const publishMinutesToAll =
    audience !== "all" && createStatus === "completed" && Boolean(createMinutes) && Boolean(body.publishMinutesToAll);

  await db.insert(meetings).values({
    id,
    societyId: auth.societyId,
    title,
    meetingType,
    meetingDate,
    meetingTime,
    location: body.location?.trim() || "Society Clubhouse",
    status: body.status ?? "scheduled",
    agenda: body.agenda?.trim() || "",
    minutes: body.minutes?.trim() || "",
    resolutions: body.resolutions?.trim() || "",
    attendeesCount: Number(body.attendeesCount ?? 0),
    audience,
    publishMinutesToAll,
    attachmentKey,
    createdBy: auth.sub,
    createdAt: now,
    updatedAt: now,
  });

  if (audience === "selected" && selectedUserIds.length > 0) {
    for (let i = 0; i < selectedUserIds.length; i += 20) {
      await db
        .insert(meetingInvitees)
        .values(
          selectedUserIds.slice(i, i + 20).map((userId) => ({
            id: newId(),
            meetingId: id,
            userId,
            societyId: auth.societyId,
            rsvpStatus: null,
            seenAt: null,
            createdAt: now,
          })),
        )
        .onConflictDoNothing();
    }
  }

  let inviteeCount = selectedUserIds.length;
  if (audience === "committee") {
    const comm = await db
      .select({ userId: societyMembers.userId })
      .from(societyMembers)
      .where(
        and(
          eq(societyMembers.societyId, auth.societyId),
          inArray(societyMembers.role, [...MEETING_COMMITTEE_ROLES]),
        ),
      );
    const commIds = Array.from(new Set(comm.map((m) => m.userId)));
    inviteeCount = commIds.length;
    const pushTargets = commIds.filter((uid) => uid !== auth.sub);
    const pushJob = sendPushToUsers(c.env, auth.societyId, pushTargets, {
      title: `${meetingType.toUpperCase()} Meeting: ${title}`,
      body: `${meetingDate}${meetingTime ? ` · ${meetingTime}` : ""} · ${body.location?.trim() || "Society Clubhouse"}`,
      url: "/meetings",
      tag: `meeting-${id}`,
    });
    try {
      c.executionCtx.waitUntil(pushJob);
    } catch {
      void pushJob;
    }
  } else if (audience === "selected") {
    const pushTargets = selectedUserIds.filter((uid) => uid !== auth.sub);
    const pushJob = sendPushToUsers(c.env, auth.societyId, pushTargets, {
      title: `${meetingType.toUpperCase()} Meeting: ${title}`,
      body: `${meetingDate}${meetingTime ? ` · ${meetingTime}` : ""} · ${body.location?.trim() || "Society Clubhouse"}`,
      url: "/meetings",
      tag: `meeting-${id}`,
    });
    try {
      c.executionCtx.waitUntil(pushJob);
    } catch {
      void pushJob;
    }
  } else {
    const eligible = await db
      .select({ userId: societyMembers.userId })
      .from(societyMembers)
      .innerJoin(users, eq(societyMembers.userId, users.id))
      .where(
        and(
          eq(societyMembers.societyId, auth.societyId),
          eq(users.status, "active"),
          sql`${societyMembers.role} != 'tenant'`,
          or(isNull(societyMembers.validTo), gte(societyMembers.validTo, now)),
        ),
      );
    const eligibleIds = Array.from(new Set(eligible.map((m) => m.userId)));
    inviteeCount = eligibleIds.length;
    const pushTargets = eligibleIds.filter((uid) => uid !== auth.sub);
    const pushJob = sendPushToUsers(c.env, auth.societyId, pushTargets, {
      title: `${meetingType.toUpperCase()} Meeting: ${title}`,
      body: `${meetingDate}${meetingTime ? ` · ${meetingTime}` : ""} · ${body.location?.trim() || "Society Clubhouse"}`,
      url: "/meetings",
      tag: `meeting-${id}`,
    });
    try {
      c.executionCtx.waitUntil(pushJob);
    } catch {
      void pushJob;
    }
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "meeting.create",
    entity: "meeting",
    entityId: id,
    diff: {
      actorRole: auth.role,
      title,
      meetingDate,
      ...(meetingTime ? { meetingTime } : {}),
      audience,
      inviteeCount,
    },
  });

  const [created] = await db.select().from(meetings).where(eq(meetings.id, id)).limit(1);
  return c.json(
    {
      meeting: {
        ...created,
        ...(audience === "selected" ? { inviteeUserIds: selectedUserIds } : {}),
      },
    },
    201,
  );
});

meetingRoutes.patch("/:id", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<{
    title?: string;
    meetingType?: "agm" | "sgm" | "committee";
    meetingDate?: string;
    meetingTime?: string | null;
    location?: string;
    status?: "scheduled" | "completed" | "cancelled";
    agenda?: string;
    minutes?: string;
    resolutions?: string;
    attendeesCount?: number;
    audience?: MeetingAudience;
    inviteeUserIds?: string[];
    publishMinutesToAll?: boolean;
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

  const nextAudience: MeetingAudience = body.audience
    ? (MEETING_AUDIENCES.has(body.audience) ? body.audience : (null as unknown as MeetingAudience))
    : ((existing.audience as MeetingAudience) || "all");
  if (!nextAudience) {
    return c.json({ error: "BAD_REQUEST", message: "Invalid audience" }, 400);
  }

  let selectedUserIds: string[] | null = null;
  if (nextAudience === "selected" && (body.inviteeUserIds !== undefined || body.audience === "selected")) {
    const requested = Array.from(
      new Set((body.inviteeUserIds ?? []).map((x) => String(x).trim()).filter(Boolean)),
    );
    if (requested.length === 0) {
      if (existing.audience === "selected" && body.inviteeUserIds === undefined) {
        selectedUserIds = null; // keep existing invitees
      } else {
        return c.json(
          { error: "BAD_REQUEST", message: "Select at least 1 member for a selected-members meeting" },
          400,
        );
      }
    } else {
      const validMembers = await db
        .select({ userId: societyMembers.userId, role: societyMembers.role })
        .from(societyMembers)
        .innerJoin(users, eq(societyMembers.userId, users.id))
        .where(
          and(
            eq(societyMembers.societyId, auth.societyId),
            inArray(societyMembers.userId, requested),
            eq(users.status, "active"),
          ),
        );
      if (validMembers.some((m) => m.role === "tenant")) {
        return c.json(
          { error: "BAD_REQUEST", message: "Tenants cannot be invited to meetings." },
          400,
        );
      }
      selectedUserIds = Array.from(new Set(validMembers.map((m) => m.userId)));
      if (selectedUserIds.length === 0) {
        return c.json({ error: "BAD_REQUEST", message: "No valid active members selected" }, 400);
      }
    }
  }

  if (existing.status === "completed" && body.status !== undefined && body.status !== "completed") {
    return c.json(
      { error: "CONFLICT", message: "Completed meetings cannot be changed back via Edit. Use Reopen with a reason." },
      409,
    );
  }

  const nextStatus = body.status ?? existing.status;
  const nextMinutes = body.minutes !== undefined ? body.minutes.trim() : (existing.minutes ?? "");
  if (body.publishMinutesToAll === true && nextAudience !== "all" && (nextStatus !== "completed" || !nextMinutes)) {
    return c.json(
      { error: "BAD_REQUEST", message: "Minutes can only be published to all after the meeting is Completed with minutes written." },
      400,
    );
  }

  const now = nowIso();
  const updates: Record<string, unknown> = { updatedAt: now, audience: nextAudience };
  if (body.title !== undefined && body.title.trim()) updates.title = body.title.trim();
  if (body.meetingType !== undefined) updates.meetingType = body.meetingType;
  if (body.meetingDate !== undefined && body.meetingDate.trim()) {
    updates.meetingDate = body.meetingDate.trim();
  }
  if (body.meetingTime !== undefined) {
    if (body.meetingTime === null || String(body.meetingTime).trim() === "") {
      updates.meetingTime = null;
    } else {
      const trimmedTime = String(body.meetingTime).trim();
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(trimmedTime)) {
        return c.json({ error: "BAD_REQUEST", message: "meetingTime must be HH:MM (24-hour)" }, 400);
      }
      updates.meetingTime = trimmedTime;
    }
  }
  if (body.location !== undefined) updates.location = body.location.trim();
  if (body.status !== undefined) updates.status = body.status;
  if (body.agenda !== undefined) updates.agenda = body.agenda.trim();
  if (body.minutes !== undefined) updates.minutes = body.minutes.trim();
  if (body.resolutions !== undefined) updates.resolutions = body.resolutions.trim();
  if (body.attendeesCount !== undefined) {
    updates.attendeesCount = Math.max(0, Number(body.attendeesCount || 0));
  }
  if (body.publishMinutesToAll !== undefined || nextAudience === "all") {
    updates.publishMinutesToAll =
      nextAudience === "all" || nextStatus !== "completed" || !nextMinutes
        ? false
        : Boolean(body.publishMinutesToAll);
  }
  if (body.attachmentKey !== undefined) {
    updates.attachmentKey =
      body.attachmentKey && body.attachmentKey.startsWith(`societies/${auth.societyId}/`)
        ? body.attachmentKey
        : null;
  }

  await db.update(meetings).set(updates).where(eq(meetings.id, id));

  if (nextAudience === "selected" && selectedUserIds !== null) {
    const existingInv = await db
      .select({ id: meetingInvitees.id, userId: meetingInvitees.userId })
      .from(meetingInvitees)
      .where(and(eq(meetingInvitees.societyId, auth.societyId), eq(meetingInvitees.meetingId, id)));
    const keepSet = new Set(selectedUserIds);
    const existingSet = new Set(existingInv.map((i) => i.userId));
    const toRemove = existingInv.filter((i) => !keepSet.has(i.userId)).map((i) => i.id);
    if (toRemove.length > 0) {
      await db.delete(meetingInvitees).where(inArray(meetingInvitees.id, toRemove));
    }
    const toAdd = selectedUserIds.filter((uid) => !existingSet.has(uid));
    for (let i = 0; i < toAdd.length; i += 20) {
      await db
        .insert(meetingInvitees)
        .values(
          toAdd.slice(i, i + 20).map((userId) => ({
            id: newId(),
            meetingId: id,
            userId,
            societyId: auth.societyId,
            rsvpStatus: null,
            seenAt: null,
            createdAt: now,
          })),
        )
        .onConflictDoNothing();
    }
  } else if (existing.audience === "selected" && nextAudience !== "selected") {
    await db
      .delete(meetingInvitees)
      .where(and(eq(meetingInvitees.societyId, auth.societyId), eq(meetingInvitees.meetingId, id)));
  }

  let inviteeCount = 0;
  if (nextAudience === "selected") {
    const invRows = await db
      .select({ userId: meetingInvitees.userId })
      .from(meetingInvitees)
      .where(and(eq(meetingInvitees.societyId, auth.societyId), eq(meetingInvitees.meetingId, id)));
    inviteeCount = invRows.length;
  } else if (nextAudience === "committee") {
    const comm = await db
      .select({ userId: societyMembers.userId })
      .from(societyMembers)
      .where(
        and(
          eq(societyMembers.societyId, auth.societyId),
          inArray(societyMembers.role, [...MEETING_COMMITTEE_ROLES]),
        ),
      );
    inviteeCount = new Set(comm.map((m) => m.userId)).size;
  }

  const [updated] = await db.select().from(meetings).where(eq(meetings.id, id)).limit(1);

  const minutesUpdated =
    (body.minutes !== undefined && body.minutes.trim() !== (existing.minutes ?? "")) ||
    (body.resolutions !== undefined && body.resolutions.trim() !== (existing.resolutions ?? ""));
  const publishMinutesChanged =
    Boolean(updated.publishMinutesToAll) !== Boolean(existing.publishMinutesToAll);

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "meeting.update",
    entity: "meeting",
    entityId: id,
    diff: {
      actorRole: auth.role,
      title: updated.title,
      meetingDate: updated.meetingDate,
      ...(updated.meetingTime ? { meetingTime: updated.meetingTime } : {}),
      status: updated.status,
      audience: updated.audience,
      inviteeCount,
      publishMinutesToAll: Boolean(updated.publishMinutesToAll),
      ...(minutesUpdated ? { minutesUpdated: true } : {}),
      ...(publishMinutesChanged ? { publishMinutesChanged: true } : {}),
    },
  });

  return c.json({ meeting: updated });
});

meetingRoutes.post("/:id/rsvp", async (c) => {
  const auth = c.get("auth");
  if (auth.role === "tenant") {
    return c.json({ error: "FORBIDDEN", message: "Tenants cannot RSVP to society meetings" }, 403);
  }
  const id = c.req.param("id");
  const body = await c.req.json<{ rsvpStatus?: "attending" | "not_attending" }>();
  if (body.rsvpStatus !== "attending" && body.rsvpStatus !== "not_attending") {
    return c.json({ error: "BAD_REQUEST", message: "rsvpStatus must be attending or not_attending" }, 400);
  }

  const db = drizzle(c.env.DB);
  const [m] = await db
    .select({ id: meetings.id, title: meetings.title, audience: meetings.audience, status: meetings.status })
    .from(meetings)
    .where(and(eq(meetings.societyId, auth.societyId), eq(meetings.id, id)))
    .limit(1);
  if (!m) {
    return c.json({ error: "NOT_FOUND", message: "Meeting not found" }, 404);
  }
  if (m.status !== "scheduled") {
    return c.json(
      { error: "CONFLICT", message: "RSVP is only open for scheduled meetings" },
      409,
    );
  }

  const [existingInv] = await db
    .select()
    .from(meetingInvitees)
    .where(
      and(
        eq(meetingInvitees.societyId, auth.societyId),
        eq(meetingInvitees.meetingId, id),
        eq(meetingInvitees.userId, auth.sub),
      ),
    )
    .limit(1);

  if (!isInviteeForMeeting(m, auth, Boolean(existingInv))) {
    return c.json({ error: "FORBIDDEN", message: "Only invited members can RSVP to this meeting" }, 403);
  }

  const now = nowIso();
  if (existingInv) {
    await db
      .update(meetingInvitees)
      .set({ rsvpStatus: body.rsvpStatus, seenAt: existingInv.seenAt ?? now })
      .where(eq(meetingInvitees.id, existingInv.id));
  } else {
    await db.insert(meetingInvitees).values({
      id: newId(),
      meetingId: id,
      userId: auth.sub,
      societyId: auth.societyId,
      rsvpStatus: body.rsvpStatus,
      seenAt: now,
      createdAt: now,
    });
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "meeting.rsvp",
    entity: "meeting",
    entityId: id,
    diff: { actorRole: auth.role, title: m.title, rsvpStatus: body.rsvpStatus },
  });

  return c.json({ ok: true, rsvpStatus: body.rsvpStatus, seenAt: existingInv?.seenAt ?? now });
});

meetingRoutes.post("/:id/seen", async (c) => {
  const auth = c.get("auth");
  if (auth.role === "tenant") {
    return c.json({ error: "FORBIDDEN", message: "Tenants cannot mark meetings seen" }, 403);
  }
  const id = c.req.param("id");
  const db = drizzle(c.env.DB);
  const [m] = await db
    .select({ id: meetings.id, title: meetings.title, audience: meetings.audience, status: meetings.status })
    .from(meetings)
    .where(and(eq(meetings.societyId, auth.societyId), eq(meetings.id, id)))
    .limit(1);
  if (!m) {
    return c.json({ error: "NOT_FOUND", message: "Meeting not found" }, 404);
  }
  if (m.status !== "scheduled") {
    return c.json(
      { error: "CONFLICT", message: "RSVP is only open for scheduled meetings" },
      409,
    );
  }

  const [existingInv] = await db
    .select()
    .from(meetingInvitees)
    .where(
      and(
        eq(meetingInvitees.societyId, auth.societyId),
        eq(meetingInvitees.meetingId, id),
        eq(meetingInvitees.userId, auth.sub),
      ),
    )
    .limit(1);

  if (!isInviteeForMeeting(m, auth, Boolean(existingInv))) {
    return c.json({ error: "FORBIDDEN", message: "Only invited members can mark this meeting seen" }, 403);
  }

  const now = existingInv?.seenAt ?? nowIso();
  if (existingInv) {
    if (!existingInv.seenAt) {
      await db.update(meetingInvitees).set({ seenAt: now }).where(eq(meetingInvitees.id, existingInv.id));
    }
  } else {
    await db.insert(meetingInvitees).values({
      id: newId(),
      meetingId: id,
      userId: auth.sub,
      societyId: auth.societyId,
      rsvpStatus: null,
      seenAt: now,
      createdAt: now,
    });
  }

  return c.json({ ok: true, seenAt: now });
});

meetingRoutes.get("/:id/responses", async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const db = drizzle(c.env.DB);
  const [m] = await db
    .select({ id: meetings.id, audience: meetings.audience, createdBy: meetings.createdBy })
    .from(meetings)
    .where(and(eq(meetings.societyId, auth.societyId), eq(meetings.id, id)))
    .limit(1);
  if (!m) {
    return c.json({ error: "NOT_FOUND", message: "Meeting not found" }, 404);
  }
  if (m.createdBy !== auth.sub && !isMeetingManager(auth.role)) {
    return c.json({ error: "FORBIDDEN", message: "Only creator, Chairman, or Secretary can view responses" }, 403);
  }

  const now = nowIso();
  const [invRows, memberRows] = await Promise.all([
    db
      .select({
        userId: meetingInvitees.userId,
        rsvpStatus: meetingInvitees.rsvpStatus,
        seenAt: meetingInvitees.seenAt,
      })
      .from(meetingInvitees)
      .where(and(eq(meetingInvitees.societyId, auth.societyId), eq(meetingInvitees.meetingId, id))),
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
  ]);

  const memberMap = new Map<string, { userId: string; name: string; role: string; flatNo: string | null }>();
  for (const mr of memberRows) {
    if (!memberMap.has(mr.userId)) memberMap.set(mr.userId, mr);
  }
  const invMap = new Map(invRows.map((i) => [i.userId, i]));

  let targetUserIds: string[];
  if (m.audience === "selected") {
    targetUserIds = invRows.map((i) => i.userId);
  } else if (m.audience === "committee") {
    targetUserIds = Array.from(memberMap.values())
      .filter((mr) => MEETING_COMMITTEE_ROLES.includes(mr.role as Role))
      .map((mr) => mr.userId);
  } else {
    targetUserIds = Array.from(memberMap.values())
      .filter((mr) => mr.role !== "tenant")
      .map((mr) => mr.userId);
  }

  const responses = targetUserIds.map((uid) => {
    const info = memberMap.get(uid);
    const inv = invMap.get(uid);
    return {
      userId: uid,
      name: info?.name || "Member",
      role: info?.role || "owner",
      flatNo: info?.flatNo ?? null,
      rsvpStatus: inv?.rsvpStatus ?? null,
      seenAt: inv?.seenAt ?? null,
    };
  });

  return c.json({
    responses,
    summary: {
      total: responses.length,
      attending: responses.filter((r) => r.rsvpStatus === "attending").length,
      notAttending: responses.filter((r) => r.rsvpStatus === "not_attending").length,
      seen: responses.filter((r) => Boolean(r.seenAt)).length,
    },
  });
});

meetingRoutes.post("/:id/reopen", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<{ reason?: string }>().catch(() => ({ reason: undefined }));
  const reason = body.reason?.trim() || "";
  if (!reason) {
    return c.json({ error: "BAD_REQUEST", message: "Reason is required to reopen a completed meeting" }, 400);
  }
  const db = drizzle(c.env.DB);
  const [existing] = await db
    .select({ id: meetings.id, title: meetings.title, status: meetings.status })
    .from(meetings)
    .where(and(eq(meetings.societyId, auth.societyId), eq(meetings.id, id)))
    .limit(1);
  if (!existing) {
    return c.json({ error: "NOT_FOUND", message: "Meeting not found" }, 404);
  }
  if (existing.status !== "completed") {
    return c.json({ error: "CONFLICT", message: "Only completed meetings can be reopened" }, 409);
  }
  const [updated] = await db
    .update(meetings)
    .set({ status: "scheduled", publishMinutesToAll: false, updatedAt: nowIso() })
    .where(and(eq(meetings.societyId, auth.societyId), eq(meetings.id, id), eq(meetings.status, "completed")))
    .returning();
  if (!updated) {
    return c.json({ error: "CONFLICT", message: "Only completed meetings can be reopened" }, 409);
  }
  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "meeting.reopen",
    entity: "meeting",
    entityId: id,
    diff: { actorRole: auth.role, title: existing.title, reason },
  });
  return c.json({ meeting: updated });
});

meetingRoutes.delete("/:id", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const db = drizzle(c.env.DB);
  const [existing] = await db
    .select({ id: meetings.id, title: meetings.title, status: meetings.status })
    .from(meetings)
    .where(and(eq(meetings.societyId, auth.societyId), eq(meetings.id, id)))
    .limit(1);
  if (!existing) {
    return c.json({ error: "NOT_FOUND", message: "Meeting not found" }, 404);
  }
  if (existing.status === "completed") {
    return c.json(
      { error: "CONFLICT", message: "Completed meetings cannot be deleted. Reopen the meeting first if needed." },
      409,
    );
  }
  const [deleted] = await db
    .delete(meetings)
    .where(
      and(
        eq(meetings.societyId, auth.societyId),
        eq(meetings.id, id),
        sql`${meetings.status} != 'completed'`,
      ),
    )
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
