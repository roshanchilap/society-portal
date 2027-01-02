import { and, asc, count, desc, eq, gte, inArray, isNull, like, notInArray, or, sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import {
  auditLog,
  bills,
  complaints,
  documentRequests,
  flats,
  meetingInvitees,
  meetings,
  noticeInvitees,
  noticeReads,
  notices,
  ownershipHistory,
  payments,
  pushSubscriptions,
  societies,
  societyContacts,
  societyMembers,
  supportMessages,
  supportTickets,
  users,
} from "../db/schema";
import { writeAuditLog } from "../lib/audit";
import { parseBankDetails, type BankDetails } from "../lib/billing";
import { generateTempPassword, hashPassword } from "../lib/crypto";
import { newId, nowIso } from "../lib/ids";
import { buildPaginationMeta, parsePagination } from "../lib/pagination";
import { INVALID_MOBILE_MSG, normalizeIndianMobile } from "../lib/phone";
import { getSocietyUsage } from "../lib/plans";
import { sendPushToUsers } from "../lib/webpush";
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

export const directoryRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

directoryRoutes.use("*", requireAuth);

/* ---------------- SOCIETY INFO ---------------- */

directoryRoutes.get("/society", async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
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
      plan: societies.plan,
      status: societies.status,
    })
    .from(societies)
    .where(eq(societies.id, auth.societyId))
    .limit(1);

  if (!society) {
    return c.json({ error: "NOT_FOUND", message: "Society not found" }, 404);
  }
  const { settingsJson, ...publicSociety } = society;
  return c.json({ society: { ...publicSociety, bankDetails: parseBankDetails(settingsJson) } });
});

directoryRoutes.patch("/society", requireRole("chairman"), async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    name?: string;
    address?: string;
    city?: string;
    registrationNo?: string;
    upiId?: string;
    bankDetails?: Partial<BankDetails> | null;
  }>();

  if (body.name !== undefined && !body.name.trim()) {
    return c.json({ error: "BAD_REQUEST", message: "Society name cannot be empty" }, 400);
  }

  const db = drizzle(c.env.DB);
  const updates: Record<string, unknown> = {};
  if (body.name !== undefined) updates.name = body.name.trim();
  if (body.address !== undefined) updates.address = body.address.trim();
  if (body.city !== undefined) updates.city = body.city.trim();
  if (body.registrationNo !== undefined) {
    updates.registrationNo = body.registrationNo.trim() || null;
  }
  if (body.upiId !== undefined) updates.upiId = body.upiId.trim() || null;
  if (body.bankDetails !== undefined) {
    const [existingSoc] = await db
      .select({ settingsJson: societies.settingsJson })
      .from(societies)
      .where(eq(societies.id, auth.societyId))
      .limit(1);
    let parsedSettings: Record<string, unknown> = {};
    try {
      parsedSettings = JSON.parse(existingSoc?.settingsJson || "{}") as Record<string, unknown>;
    } catch {
      parsedSettings = {};
    }
    if (body.bankDetails === null) {
      delete parsedSettings.bankDetails;
    } else {
      const nextBd: BankDetails = {
        accountName: (body.bankDetails.accountName || "").trim(),
        bankName: (body.bankDetails.bankName || "").trim(),
        accountNo: (body.bankDetails.accountNo || "").trim(),
        ifsc: (body.bankDetails.ifsc || "").trim().toUpperCase(),
      };
      if (Boolean(nextBd.accountNo) !== Boolean(nextBd.ifsc)) {
        return c.json(
          { error: "BAD_REQUEST", message: "Please provide both Account Number and IFSC code together (or leave both empty)." },
          400,
        );
      }
      if (nextBd.accountNo && !/^\d{9,18}$/.test(nextBd.accountNo)) {
        return c.json(
          { error: "BAD_REQUEST", message: "Bank account number must be 9 to 18 digits." },
          400,
        );
      }
      if (nextBd.ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(nextBd.ifsc)) {
        return c.json(
          { error: "BAD_REQUEST", message: "Invalid IFSC code format (expected e.g. SBIN0001234)." },
          400,
        );
      }
      if (nextBd.accountName || nextBd.bankName || nextBd.accountNo || nextBd.ifsc) {
        parsedSettings.bankDetails = nextBd;
      } else {
        delete parsedSettings.bankDetails;
      }
    }
    updates.settingsJson = JSON.stringify(parsedSettings);
  }

  if (Object.keys(updates).length > 0) {
    await db.update(societies).set(updates).where(eq(societies.id, auth.societyId));
    await writeAuditLog(db, {
      societyId: auth.societyId,
      userId: auth.sub,
      action: "society.update",
      entity: "society",
      entityId: auth.societyId,
      diff: { actorRole: auth.role, updatedFields: Object.keys(updates) },
    });
  }

  const [updated] = await db
    .select({
      id: societies.id,
      slug: societies.slug,
      name: societies.name,
      address: societies.address,
      city: societies.city,
      registrationNo: societies.registrationNo,
      upiId: societies.upiId,
      settingsJson: societies.settingsJson,
      plan: societies.plan,
      status: societies.status,
    })
    .from(societies)
    .where(eq(societies.id, auth.societyId))
    .limit(1);

  if (!updated) {
    return c.json({ error: "NOT_FOUND", message: "Society not found" }, 404);
  }
  const { settingsJson: updatedSettingsJson, ...publicUpdated } = updated;
  return c.json({ society: { ...publicUpdated, bankDetails: parseBankDetails(updatedSettingsJson) } });
});

/* ---------------- UTILITY & EMERGENCY CONTACTS ---------------- */

directoryRoutes.get("/contacts", async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const rows = await db
    .select()
    .from(societyContacts)
    .where(eq(societyContacts.societyId, auth.societyId))
    .orderBy(societyContacts.category, societyContacts.name);
  return c.json({ contacts: rows });
});

directoryRoutes.post("/contacts", requireRole(...COMMITTEE_DIRECTORY_ROLES), async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    name?: string;
    category?: string;
    phone?: string;
    notes?: string;
  }>();

  if (!body.name?.trim() || !body.phone?.trim()) {
    return c.json({ error: "BAD_REQUEST", message: "name and phone are required" }, 400);
  }

  const db = drizzle(c.env.DB);
  const id = newId();
  await db.insert(societyContacts).values({
    id,
    societyId: auth.societyId,
    name: body.name.trim(),
    category: body.category?.trim() || "utility",
    phone: body.phone.trim(),
    notes: body.notes?.trim() || null,
    createdBy: auth.sub,
    createdAt: nowIso(),
  });

  const [created] = await db
    .select()
    .from(societyContacts)
    .where(eq(societyContacts.id, id))
    .limit(1);

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "contact.create",
    entity: "society_contact",
    entityId: id,
    diff: { actorRole: auth.role, name: created.name, category: created.category },
  });

  return c.json({ contact: created }, 201);
});

directoryRoutes.patch("/contacts/:id", requireRole(...COMMITTEE_DIRECTORY_ROLES), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<{
    name?: string;
    category?: string;
    phone?: string;
    notes?: string | null;
  }>();

  if (!body.name?.trim() || !body.phone?.trim()) {
    return c.json({ error: "BAD_REQUEST", message: "name and phone are required" }, 400);
  }

  const db = drizzle(c.env.DB);
  const [existing] = await db
    .select()
    .from(societyContacts)
    .where(and(eq(societyContacts.societyId, auth.societyId), eq(societyContacts.id, id)))
    .limit(1);

  if (!existing) {
    return c.json({ error: "NOT_FOUND", message: "Contact not found" }, 404);
  }

  const isOfficeBearer = COMMITTEE_ROLES.includes(auth.role);
  if (!isOfficeBearer && existing.createdBy !== auth.sub) {
    return c.json(
      { error: "FORBIDDEN", message: "Committee members can only edit contacts they added" },
      403,
    );
  }

  await db
    .update(societyContacts)
    .set({
      name: body.name.trim(),
      category: body.category?.trim() || existing.category,
      phone: body.phone.trim(),
      notes: body.notes !== undefined ? body.notes?.trim() || null : existing.notes,
    })
    .where(and(eq(societyContacts.societyId, auth.societyId), eq(societyContacts.id, id)));

  const [updated] = await db
    .select()
    .from(societyContacts)
    .where(eq(societyContacts.id, id))
    .limit(1);

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "contact.update",
    entity: "society_contact",
    entityId: id,
    diff: { actorRole: auth.role, name: updated.name, category: updated.category },
  });

  return c.json({ contact: updated });
});

directoryRoutes.delete("/contacts/:id", requireRole(...COMMITTEE_DIRECTORY_ROLES), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const db = drizzle(c.env.DB);

  const [existing] = await db
    .select({ id: societyContacts.id, createdBy: societyContacts.createdBy })
    .from(societyContacts)
    .where(and(eq(societyContacts.societyId, auth.societyId), eq(societyContacts.id, id)))
    .limit(1);

  if (!existing) {
    return c.json({ error: "NOT_FOUND", message: "Contact not found" }, 404);
  }

  const isOfficeBearer = COMMITTEE_ROLES.includes(auth.role);
  if (!isOfficeBearer && existing.createdBy !== auth.sub) {
    return c.json(
      { error: "FORBIDDEN", message: "Committee members can only delete contacts they added" },
      403,
    );
  }

  await db
    .delete(societyContacts)
    .where(and(eq(societyContacts.societyId, auth.societyId), eq(societyContacts.id, id)));

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "contact.delete",
    entity: "society_contact",
    entityId: id,
    diff: { actorRole: auth.role },
  });

  return c.json({ ok: true });
});

/* ---------------- WEB PUSH (VAPID) SUBSCRIPTIONS ---------------- */

directoryRoutes.get("/push/vapid-key", async (c) => {
  return c.json({
    publicKey: c.env.VAPID_PUBLIC_KEY || null,
    configured: Boolean(c.env.VAPID_PUBLIC_KEY && c.env.VAPID_PRIVATE_KEY),
  });
});

directoryRoutes.post("/push/subscribe", async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    endpoint?: string;
    keys?: { p256dh?: string; auth?: string };
  }>();

  const endpoint = body.endpoint?.trim();
  const p256dh = body.keys?.p256dh?.trim();
  const authKey = body.keys?.auth?.trim();

  if (!endpoint || !p256dh || !authKey) {
    return c.json(
      { error: "BAD_REQUEST", message: "endpoint and keys (p256dh, auth) are required" },
      400,
    );
  }
  try {
    const parsedUrl = new URL(endpoint);
    const host = parsedUrl.hostname.toLowerCase();
    const allowedPushHost =
      host === "fcm.googleapis.com" ||
      host === "updates.push.services.mozilla.com" ||
      host === "push.services.mozilla.com" ||
      host.endsWith(".push.apple.com") ||
      host.endsWith(".notify.windows.com") ||
      host.endsWith(".push.microsoft.com");
    if (parsedUrl.protocol !== "https:" || !allowedPushHost) {
      return c.json({ error: "BAD_REQUEST", message: "Unsupported push subscription endpoint host" }, 400);
    }
  } catch {
    return c.json({ error: "BAD_REQUEST", message: "Invalid push subscription endpoint URL" }, 400);
  }

  const db = drizzle(c.env.DB);
  const [existingSub] = await db
    .select({ userId: pushSubscriptions.userId })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.endpoint, endpoint))
    .limit(1);
  if (existingSub && existingSub.userId !== auth.sub) {
    return c.json({ error: "FORBIDDEN", message: "Push endpoint belongs to another user" }, 403);
  }
  const now = nowIso();
  const ua = c.req.header("user-agent")?.slice(0, 200) || null;

  await db
    .insert(pushSubscriptions)
    .values({
      id: newId(),
      societyId: auth.societyId,
      userId: auth.sub,
      endpoint,
      p256dh,
      auth: authKey,
      userAgent: ua,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: {
        societyId: auth.societyId,
        userId: auth.sub,
        p256dh,
        auth: authKey,
        userAgent: ua,
        updatedAt: now,
      },
    });

  return c.json({ ok: true }, 201);
});

directoryRoutes.post("/push/unsubscribe", async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{ endpoint?: string }>();
  if (!body.endpoint?.trim()) {
    return c.json({ error: "BAD_REQUEST", message: "endpoint is required" }, 400);
  }
  const db = drizzle(c.env.DB);
  await db
    .delete(pushSubscriptions)
    .where(
      and(
        eq(pushSubscriptions.societyId, auth.societyId),
        eq(pushSubscriptions.userId, auth.sub),
        eq(pushSubscriptions.endpoint, body.endpoint.trim()),
      ),
    );
  return c.json({ ok: true });
});

directoryRoutes.post("/push/test", async (c) => {
  const auth = c.get("auth");
  const result = await sendPushToUsers(c.env, auth.societyId, [auth.sub], {
    title: "Society Portal Alerts Active",
    body: "You will now receive lock-screen alerts for bills, receipts, and notices.",
    url: "/dashboard",
    tag: "test-push",
  });
  return c.json(result);
});

/* ---------------- SOCIETY SUPPORT INBOX (COMMITTEE -> SUPERADMIN) ---------------- */

directoryRoutes.get("/support", requireRole(...COMMITTEE_ROLES), async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const rows = await db
    .select({
      id: supportTickets.id,
      subject: supportTickets.subject,
      message: supportTickets.message,
      priority: supportTickets.priority,
      status: supportTickets.status,
      adminReply: supportTickets.adminReply,
      repliedAt: supportTickets.repliedAt,
      createdAt: supportTickets.createdAt,
      senderName: users.name,
    })
    .from(supportTickets)
    .innerJoin(users, eq(supportTickets.userId, users.id))
    .where(eq(supportTickets.societyId, auth.societyId))
    .orderBy(desc(supportTickets.createdAt))
    .limit(50);

  return c.json({ tickets: rows });
});

directoryRoutes.post("/support", requireRole(...COMMITTEE_ROLES), async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    subject?: string;
    message?: string;
    priority?: "normal" | "urgent";
  }>();

  const subject = body.subject?.trim();
  const message = body.message?.trim();
  if (!subject || !message) {
    return c.json({ error: "BAD_REQUEST", message: "subject and message are required" }, 400);
  }

  const db = drizzle(c.env.DB);
  const id = newId();
  const now = nowIso();
  await db.insert(supportTickets).values({
    id,
    societyId: auth.societyId,
    userId: auth.sub,
    subject,
    message,
    priority: body.priority === "urgent" ? "urgent" : "normal",
    status: "open",
    createdAt: now,
    updatedAt: now,
  });

  const [created] = await db
    .select()
    .from(supportTickets)
    .where(eq(supportTickets.id, id))
    .limit(1);
  return c.json({ ticket: created }, 201);
});

directoryRoutes.get("/support/:id/messages", requireRole(...COMMITTEE_ROLES), async (c) => {
  const auth = c.get("auth");
  const ticketId = c.req.param("id");
  const db = drizzle(c.env.DB);

  const [ticket] = await db
    .select()
    .from(supportTickets)
    .where(and(eq(supportTickets.societyId, auth.societyId), eq(supportTickets.id, ticketId)))
    .limit(1);

  if (!ticket) {
    return c.json({ error: "NOT_FOUND", message: "Ticket not found" }, 404);
  }

  const messages = await db
    .select({
      id: supportMessages.id,
      senderId: supportMessages.senderId,
      senderRole: supportMessages.senderRole,
      senderName: users.name,
      message: supportMessages.message,
      createdAt: supportMessages.createdAt,
    })
    .from(supportMessages)
    .innerJoin(users, eq(supportMessages.senderId, users.id))
    .where(eq(supportMessages.ticketId, ticketId))
    .orderBy(asc(supportMessages.createdAt));

  return c.json({ ticket, messages });
});

directoryRoutes.post("/support/:id/messages", requireRole(...COMMITTEE_ROLES), async (c) => {
  const auth = c.get("auth");
  const ticketId = c.req.param("id");
  const body = await c.req.json<{ message?: string }>();
  const message = body.message?.trim();
  if (!message) {
    return c.json({ error: "BAD_REQUEST", message: "message is required" }, 400);
  }

  const db = drizzle(c.env.DB);
  const [ticket] = await db
    .select()
    .from(supportTickets)
    .where(and(eq(supportTickets.societyId, auth.societyId), eq(supportTickets.id, ticketId)))
    .limit(1);

  if (!ticket) {
    return c.json({ error: "NOT_FOUND", message: "Ticket not found" }, 404);
  }

  const now = nowIso();
  const id = newId();
  await db.batch([
    db.insert(supportMessages).values({
      id,
      ticketId,
      senderId: auth.sub,
      senderRole: "society",
      message,
      createdAt: now,
    }),
    db
      .update(supportTickets)
      .set({
        status: ticket.status === "resolved" ? "open" : ticket.status,
        updatedAt: now,
      })
      .where(eq(supportTickets.id, ticketId)),
  ]);

  return c.json({ ok: true, id }, 201);
});

/* ---------------- AUDIT LOG (COMMITTEE VIEW) ---------------- */

directoryRoutes.get("/audit-log", requireRole(...COMMITTEE_ROLES), async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const { page, limit, offset } = parsePagination(c, 25, 100, 100);

  const [[countRow], rows] = await Promise.all([
    db.select({ total: count() }).from(auditLog).where(eq(auditLog.societyId, auth.societyId)),
    db
      .select({
        id: auditLog.id,
        action: auditLog.action,
        entity: auditLog.entity,
        entityId: auditLog.entityId,
        diffJson: auditLog.diffJson,
        createdAt: auditLog.createdAt,
        actorName: users.name,
        actorRole: societyMembers.role,
      })
      .from(auditLog)
      .innerJoin(users, eq(auditLog.userId, users.id))
      .leftJoin(
        societyMembers,
        and(eq(societyMembers.societyId, auth.societyId), eq(societyMembers.userId, auditLog.userId)),
      )
      .where(eq(auditLog.societyId, auth.societyId))
      .orderBy(desc(auditLog.createdAt))
      .limit(limit)
      .offset(offset),
  ]);

  return c.json({
    logs: rows,
    pagination: buildPaginationMeta(page, limit, Number(countRow?.total ?? 0)),
  });
});

/* ---------------- COMMITTEE MEMBERS ---------------- */

directoryRoutes.get("/committee", async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);

  const rows = await db
    .select({
      id: societyMembers.id,
      role: societyMembers.role,
      name: users.name,
      mobile: users.mobile,
      avatarKey: users.avatarKey,
      flatNo: flats.flatNo,
    })
    .from(societyMembers)
    .innerJoin(users, eq(societyMembers.userId, users.id))
    .leftJoin(flats, eq(societyMembers.flatId, flats.id))
    .where(
      and(
        eq(societyMembers.societyId, auth.societyId),
        inArray(societyMembers.role, [...COMMITTEE_DIRECTORY_ROLES]),
        eq(users.status, "active"),
      ),
    )
    .orderBy(users.name);

  const roleOrder: Record<string, number> = {
    chairman: 1,
    secretary: 2,
    treasurer: 3,
    committee: 4,
    manager: 5,
  };
  rows.sort((a, b) => (roleOrder[a.role] ?? 99) - (roleOrder[b.role] ?? 99) || a.name.localeCompare(b.name));

  return c.json({ committee: rows });
});

/* ---------------- ALL SOCIETY MEMBERS DIRECTORY ---------------- */

directoryRoutes.get("/members", async (c) => {
  const auth = c.get("auth");
  const canViewAllPhones = COMMITTEE_DIRECTORY_ROLES.includes(auth.role);
  const db = drizzle(c.env.DB);
  const { page, limit, offset } = parsePagination(c, 25, 200, 200);
  const roleFilter = c.req.query("role")?.trim();
  const q = c.req.query("q")?.trim();
  const now = nowIso();

  const conditions: SQL[] = [
    eq(societyMembers.societyId, auth.societyId),
    eq(users.status, "active"),
    or(isNull(societyMembers.validTo), gte(societyMembers.validTo, now))!,
  ];

  if (roleFilter === "committee") {
    conditions.push(inArray(societyMembers.role, ["chairman", "secretary", "treasurer", "committee", "manager"]));
  } else if (roleFilter && roleFilter !== "all") {
    conditions.push(eq(societyMembers.role, roleFilter));
  }

  if (q) {
    const pattern = `%${q}%`;
    const searchConds: SQL[] = [like(users.name, pattern), like(flats.flatNo, pattern)];
    if (canViewAllPhones) {
      searchConds.push(like(users.mobile, pattern));
    } else {
      searchConds.push(and(eq(societyMembers.directoryOptIn, true), like(users.mobile, pattern))!);
    }
    conditions.push(or(...searchConds)!);
  }

  const whereClause = and(...conditions);

  const [[countRow], rows] = await Promise.all([
    db
      .select({ total: count() })
      .from(societyMembers)
      .innerJoin(users, eq(societyMembers.userId, users.id))
      .leftJoin(flats, eq(societyMembers.flatId, flats.id))
      .where(whereClause),
    db
      .select({
        id: societyMembers.id,
        userId: users.id,
        name: users.name,
        nameMr: users.nameMr,
        mobile: users.mobile,
        avatarKey: users.avatarKey,
        role: societyMembers.role,
        flatId: societyMembers.flatId,
        flatNo: flats.flatNo,
        validFrom: societyMembers.validFrom,
        validTo: societyMembers.validTo,
        directoryOptIn: societyMembers.directoryOptIn,
      })
      .from(societyMembers)
      .innerJoin(users, eq(societyMembers.userId, users.id))
      .leftJoin(flats, eq(societyMembers.flatId, flats.id))
      .where(whereClause)
      .orderBy(flats.flatNo, users.name)
      .limit(limit)
      .offset(offset),
  ]);

  const tenantFlatIds = Array.from(
    new Set(rows.filter((r) => r.role === "tenant" && r.flatId).map((r) => r.flatId as string)),
  );
  const ownerRows =
    tenantFlatIds.length > 0
      ? await db
          .select({
            flatId: societyMembers.flatId,
            name: users.name,
            isPrimary: societyMembers.isPrimary,
          })
          .from(societyMembers)
          .innerJoin(users, eq(societyMembers.userId, users.id))
          .where(
            and(
              eq(societyMembers.societyId, auth.societyId),
              inArray(societyMembers.flatId, tenantFlatIds),
              eq(users.status, "active"),
              or(isNull(societyMembers.validTo), gte(societyMembers.validTo, now)),
              notInArray(societyMembers.role, ["tenant", "family", "guard", "staff", "auditor"]),
            ),
          )
          .orderBy(desc(societyMembers.isPrimary))
      : [];
  const ownerByFlat = new Map<string, string>();
  for (const o of ownerRows) {
    if (o.flatId && !ownerByFlat.has(o.flatId)) {
      ownerByFlat.set(o.flatId, o.name);
    }
  }

  const activeRows = rows.map((r) => ({
    id: r.id,
    name: r.name,
    nameMr: r.nameMr,
    avatarKey: r.avatarKey,
    role: r.role,
    flatNo: r.flatNo,
    flatOwnerName: r.role === "tenant" && r.flatId ? ownerByFlat.get(r.flatId) ?? null : null,
    validTo: r.validTo,
    directoryOptIn: r.directoryOptIn,
    mobile: canViewAllPhones || r.directoryOptIn ? r.mobile : null,
  }));

  return c.json({
    members: activeRows,
    pagination: buildPaginationMeta(page, limit, Number(countRow?.total ?? 0)),
  });
});

directoryRoutes.post(
  "/members",
  requireRole("chairman", "secretary"),
  async (c) => {
    const auth = c.get("auth");
    const body = await c.req.json<{
      name?: string;
      nameMr?: string | null;
      mobile?: string;
      role?: Role;
      flatId?: string | null;
      password?: string;
    }>();

    const name = body.name?.trim();
    const nameMr = body.nameMr?.trim() ? body.nameMr.trim().slice(0, 120) : null;
    const mobile = normalizeIndianMobile(body.mobile);
    const role: Role = body.role ?? "owner";

    if (!mobile) {
      return c.json({ error: "BAD_REQUEST", message: INVALID_MOBILE_MSG }, 400);
    }
    if (!name || !SOCIETY_ASSIGNABLE_ROLES.includes(role)) {
      return c.json({ error: "BAD_REQUEST", message: "Valid name and assignable role required" }, 400);
    }
    if (auth.role !== "chairman" && !RESIDENT_ROLES.includes(role)) {
      return c.json(
        { error: "FORBIDDEN", message: "Only Chairman can assign committee or manager roles" },
        403,
      );
    }

    const db = drizzle(c.env.DB);
    if (body.flatId) {
      const [validFlat] = await db
        .select({ id: flats.id })
        .from(flats)
        .where(and(eq(flats.id, body.flatId), eq(flats.societyId, auth.societyId), isNull(flats.deletedAt)))
        .limit(1);
      if (!validFlat) {
        return c.json({ error: "NOT_FOUND", message: "Flat not found in this society" }, 404);
      }
    }

    const now = nowIso();
    const [existingUser] = await db.select().from(users).where(eq(users.mobile, mobile)).limit(1);
    const userId = existingUser ? existingUser.id : newId();

    let tempPassword: string | null = null;
    if (!existingUser) {
      const rawPass = body.password?.trim() || generateTempPassword();
      if (!body.password?.trim()) tempPassword = rawPass;
      await db.insert(users).values({
        id: userId,
        mobile,
        name,
        nameMr,
        passwordHash: await hashPassword(rawPass),
        mustChangePassword: !body.password?.trim(),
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
      if (auth.role !== "chairman" && COMMITTEE_DIRECTORY_ROLES.includes(existingMember.role as Role)) {
        return c.json(
          { error: "FORBIDDEN", message: "Only Chairman can modify committee members" },
          403,
        );
      }
      const resolvedFlat = body.flatId !== undefined ? body.flatId || null : existingMember.flatId;
      await db
        .update(societyMembers)
        .set({
          role,
          flatId: resolvedFlat,
          validTo: null,
          ...(role === "owner" && resolvedFlat ? { isPrimary: true } : {}),
        })
        .where(eq(societyMembers.id, existingMember.id));
      if (role === "owner" && resolvedFlat) {
        const [existingOwn] = await db
          .select({ id: ownershipHistory.id })
          .from(ownershipHistory)
          .where(
            and(
              eq(ownershipHistory.societyId, auth.societyId),
              eq(ownershipHistory.flatId, resolvedFlat),
              eq(ownershipHistory.userId, userId),
              isNull(ownershipHistory.endDate),
            ),
          )
          .limit(1);
        if (!existingOwn) {
          await db.insert(ownershipHistory).values({
            id: newId(),
            societyId: auth.societyId,
            flatId: resolvedFlat,
            userId,
            startDate: now.slice(0, 10),
            endDate: null,
            note: "Updated as flat owner",
          });
        }
      }
      return c.json({ ok: true, id: existingMember.id, updated: true, tempPassword }, 200);
    }

    const memberId = newId();
    const usage = await getSocietyUsage(db, auth.societyId);
    if (usage.membersCount >= usage.limits.maxMembers) {
      return c.json(
        {
          error: "PLAN_LIMIT_REACHED",
          message: `Plan limit reached: ${usage.plan} plan allows up to ${usage.limits.maxMembers} active members. Contact Superadmin to upgrade.`,
        },
        403,
      );
    }
    await db.insert(societyMembers).values({
      id: memberId,
      societyId: auth.societyId,
      userId,
      flatId: body.flatId || null,
      role,
      isPrimary: role === "owner",
      validFrom: now,
      directoryOptIn: false,
    });

    if (role === "owner" && body.flatId) {
      const [existingOwn] = await db
        .select({ id: ownershipHistory.id })
        .from(ownershipHistory)
        .where(
          and(
            eq(ownershipHistory.societyId, auth.societyId),
            eq(ownershipHistory.flatId, body.flatId),
            eq(ownershipHistory.userId, userId),
            isNull(ownershipHistory.endDate),
          ),
        )
        .limit(1);
      if (!existingOwn) {
        await db.insert(ownershipHistory).values({
          id: newId(),
          societyId: auth.societyId,
          flatId: body.flatId,
          userId,
          startDate: now.slice(0, 10),
          endDate: null,
          note: "Added as flat owner",
        });
      }
    }

    await writeAuditLog(db, {
      societyId: auth.societyId,
      userId: auth.sub,
      action: "member.add",
      entity: "society_member",
      entityId: memberId,
      diff: { actorRole: auth.role, name, role },
    });

    return c.json({ ok: true, id: memberId, tempPassword }, 201);
  },
);

directoryRoutes.patch(
  "/members/:memberId",
  requireRole("chairman", "secretary"),
  async (c) => {
    const auth = c.get("auth");
    const memberId = c.req.param("memberId");
    const body = await c.req.json<{
      flatId?: string | null;
      role?: Role;
      name?: string;
      nameMr?: string | null;
      mobile?: string;
      newPassword?: string;
    }>();

    const db = drizzle(c.env.DB);
    const [target] = await db
      .select()
      .from(societyMembers)
      .where(and(eq(societyMembers.societyId, auth.societyId), eq(societyMembers.id, memberId)))
      .limit(1);

    if (!target) {
      return c.json({ error: "NOT_FOUND", message: "Member not found" }, 404);
    }

    if (auth.role !== "chairman" && COMMITTEE_DIRECTORY_ROLES.includes(target.role as Role)) {
      return c.json(
        { error: "FORBIDDEN", message: "Only Chairman can modify committee or manager accounts" },
        403,
      );
    }

    const nextRole = body.role ?? (target.role as Role);
    if (!SOCIETY_ASSIGNABLE_ROLES.includes(nextRole)) {
      return c.json({ error: "BAD_REQUEST", message: "Invalid role" }, 400);
    }
    if (target.userId === auth.sub && nextRole !== target.role) {
      return c.json({ error: "FORBIDDEN", message: "You cannot change your own role" }, 403);
    }
    if (auth.role !== "chairman" && !RESIDENT_ROLES.includes(nextRole)) {
      return c.json(
        { error: "FORBIDDEN", message: "Only Chairman can assign committee or manager roles" },
        403,
      );
    }

    if (body.flatId) {
      const [validFlat] = await db
        .select({ id: flats.id })
        .from(flats)
        .where(and(eq(flats.id, body.flatId), eq(flats.societyId, auth.societyId), isNull(flats.deletedAt)))
        .limit(1);
      if (!validFlat) {
        return c.json({ error: "NOT_FOUND", message: "Flat not found in this society" }, 404);
      }
    }

    if (body.newPassword !== undefined && body.newPassword.trim() !== "") {
      if (auth.role !== "chairman") {
        return c.json(
          { error: "FORBIDDEN", message: "Only Chairman can reset another member's password" },
          403,
        );
      }
      if (body.newPassword.trim().length < 6) {
        return c.json({ error: "BAD_REQUEST", message: "New password must be 6+ characters" }, 400);
      }
      await db
        .update(users)
        .set({
          passwordHash: await hashPassword(body.newPassword.trim()),
          tokenVersion: sql`${users.tokenVersion} + 1`,
          mustChangePassword: true,
        })
        .where(eq(users.id, target.userId));
      await writeAuditLog(db, {
        societyId: auth.societyId,
        userId: auth.sub,
        action: "member.password_reset",
        entity: "user",
        entityId: target.userId,
      });
    }

    const [targetUser] = await db
      .select({ name: users.name, nameMr: users.nameMr, mobile: users.mobile })
      .from(users)
      .where(eq(users.id, target.userId))
      .limit(1);

    const nextNameMrParam =
      body.nameMr !== undefined
        ? body.nameMr?.trim()
          ? body.nameMr.trim().slice(0, 120)
          : null
        : undefined;
    const changedFields: string[] = [];
    if (nextNameMrParam !== undefined && nextNameMrParam !== targetUser?.nameMr) {
      changedFields.push("nameMr");
    }
    if (body.mobile !== undefined) {
      const normalized = normalizeIndianMobile(body.mobile);
      if (!normalized) {
        return c.json({ error: "BAD_REQUEST", message: INVALID_MOBILE_MSG }, 400);
      }
      const [conflict] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.mobile, normalized))
        .limit(1);
      if (conflict && conflict.id !== target.userId) {
        return c.json(
          { error: "CONFLICT", message: "This mobile number is already registered to another user" },
          409,
        );
      }
      if (normalized !== targetUser?.mobile) changedFields.push("mobile");
      if (body.name?.trim() && body.name.trim() !== targetUser?.name) changedFields.push("name");
      await db
        .update(users)
        .set({
          mobile: normalized,
          ...(body.name?.trim() ? { name: body.name.trim() } : {}),
          ...(nextNameMrParam !== undefined ? { nameMr: nextNameMrParam } : {}),
        })
        .where(eq(users.id, target.userId));
    } else if (body.name?.trim() || nextNameMrParam !== undefined) {
      if (body.name?.trim() && body.name.trim() !== targetUser?.name) changedFields.push("name");
      await db
        .update(users)
        .set({
          ...(body.name?.trim() ? { name: body.name.trim() } : {}),
          ...(nextNameMrParam !== undefined ? { nameMr: nextNameMrParam } : {}),
        })
        .where(eq(users.id, target.userId));
    }

    if (COMMITTEE_ROLES.includes(target.role as Role) && !COMMITTEE_ROLES.includes(nextRole)) {
      const committeeRows = await db
        .select({ id: societyMembers.id })
        .from(societyMembers)
        .where(
          and(
            eq(societyMembers.societyId, auth.societyId),
            inArray(societyMembers.role, [...COMMITTEE_ROLES]),
          ),
        );
      if (committeeRows.length <= 1) {
        return c.json(
          { error: "CONFLICT", message: "Cannot remove the last committee admin" },
          409,
        );
      }
    }

    const nextFlatId = body.flatId !== undefined ? body.flatId || null : target.flatId;
    if (nextFlatId !== target.flatId) changedFields.push("flat");
    if (nextRole !== target.role) changedFields.push("role");

    await db
      .update(societyMembers)
      .set({
        flatId: nextFlatId,
        role: nextRole,
        ...(nextRole === "owner" && nextFlatId ? { isPrimary: true } : {}),
        ...((nextRole === "tenant" || nextRole === "family" || !nextFlatId) ? { isPrimary: false } : {}),
      })
      .where(eq(societyMembers.id, target.id));

    // Keep ownership_history in sync for owner assignments/changes
    const todayDate = nowIso().slice(0, 10);
    if (
      target.flatId &&
      (nextFlatId !== target.flatId || nextRole === "tenant" || nextRole === "family")
    ) {
      await db
        .update(ownershipHistory)
        .set({ endDate: todayDate })
        .where(
          and(
            eq(ownershipHistory.societyId, auth.societyId),
            eq(ownershipHistory.flatId, target.flatId),
            eq(ownershipHistory.userId, target.userId),
            isNull(ownershipHistory.endDate),
          ),
        );
    }
    if (nextRole === "owner" && nextFlatId) {
      const [existingOwn] = await db
        .select({ id: ownershipHistory.id })
        .from(ownershipHistory)
        .where(
          and(
            eq(ownershipHistory.societyId, auth.societyId),
            eq(ownershipHistory.flatId, nextFlatId),
            eq(ownershipHistory.userId, target.userId),
            isNull(ownershipHistory.endDate),
          ),
        )
        .limit(1);
      if (!existingOwn) {
        await db.insert(ownershipHistory).values({
          id: newId(),
          societyId: auth.societyId,
          flatId: nextFlatId,
          userId: target.userId,
          startDate: todayDate,
          endDate: null,
          note: "Updated as flat owner",
        });
      }
    }

    if (changedFields.length > 0) {
      await writeAuditLog(db, {
        societyId: auth.societyId,
        userId: auth.sub,
        action: "member.update",
        entity: "member",
        entityId: target.id,
        diff: {
          actorRole: auth.role,
          name: body.name?.trim() || targetUser?.name || null,
          role: nextRole,
          ...(nextRole !== target.role ? { oldRole: target.role } : {}),
          fields: changedFields,
        },
      });
    }

    return c.json({ ok: true });
  },
);

directoryRoutes.delete(
  "/members/:memberId",
  requireRole("chairman"),
  async (c) => {
    const auth = c.get("auth");
    const memberId = c.req.param("memberId");
    const db = drizzle(c.env.DB);

    const [target] = await db
      .select()
      .from(societyMembers)
      .where(and(eq(societyMembers.societyId, auth.societyId), eq(societyMembers.id, memberId)))
      .limit(1);

    if (!target) {
      return c.json({ error: "NOT_FOUND", message: "Member not found" }, 404);
    }

    if (target.userId === auth.sub) {
      return c.json({ error: "CONFLICT", message: "You cannot delete yourself" }, 409);
    }

    if (COMMITTEE_ROLES.includes(target.role as Role)) {
      const committeeRows = await db
        .select({ id: societyMembers.id })
        .from(societyMembers)
        .where(
          and(
            eq(societyMembers.societyId, auth.societyId),
            inArray(societyMembers.role, [...COMMITTEE_ROLES]),
          ),
        );
      if (committeeRows.length <= 1) {
        return c.json(
          { error: "CONFLICT", message: "Cannot delete the last committee admin" },
          409,
        );
      }
    }

    await db
      .delete(societyMembers)
      .where(and(eq(societyMembers.societyId, auth.societyId), eq(societyMembers.id, memberId)));

    await writeAuditLog(db, {
      societyId: auth.societyId,
      userId: auth.sub,
      action: "member.delete",
      entity: "society_member",
      entityId: memberId,
      diff: { actorRole: auth.role, removedUserId: target.userId, oldRole: target.role },
    });

    return c.json({ ok: true });
  },
);

directoryRoutes.post("/committee", requireRole("chairman"), async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    name?: string;
    mobile?: string;
    role?: Role;
    flatId?: string | null;
  }>();

  const name = body.name?.trim();
  const mobile = normalizeIndianMobile(body.mobile);
  const role = body.role ?? "committee";

  if (!mobile) {
    return c.json({ error: "BAD_REQUEST", message: INVALID_MOBILE_MSG }, 400);
  }
  if (!name || !COMMITTEE_DIRECTORY_ROLES.includes(role)) {
    return c.json({ error: "BAD_REQUEST", message: "Valid name and committee role required" }, 400);
  }

  const db = drizzle(c.env.DB);
  const now = nowIso();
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
    await db
      .update(societyMembers)
      .set({
        role,
        flatId: body.flatId !== undefined ? body.flatId || null : existingMember.flatId,
      })
      .where(eq(societyMembers.id, existingMember.id));
  } else {
    await db.insert(societyMembers).values({
      id: newId(),
      societyId: auth.societyId,
      userId,
      flatId: body.flatId || null,
      role,
      isPrimary: false,
      validFrom: now,
      directoryOptIn: true,
    });
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "committee.assign",
    entity: "society_member",
    entityId: existingMember?.id ?? userId,
    diff: { actorRole: auth.role, name, role },
  });

  return c.json({ ok: true, userId, role, tempPassword }, 201);
});

directoryRoutes.patch("/committee/:memberId", requireRole("chairman"), async (c) => {
  const auth = c.get("auth");
  const memberId = c.req.param("memberId");
  const body = await c.req.json<{ role?: Role }>();

  const db = drizzle(c.env.DB);
  const [target] = await db
    .select()
    .from(societyMembers)
    .where(and(eq(societyMembers.societyId, auth.societyId), eq(societyMembers.id, memberId)))
    .limit(1);

  if (!target) {
    return c.json({ error: "NOT_FOUND", message: "Member not found" }, 404);
  }

  const nextRole = body.role ?? "owner";
  if (!COMMITTEE_ROLES.includes(nextRole)) {
    const committeeCount = await db
      .select({ id: societyMembers.id })
      .from(societyMembers)
      .where(
        and(
          eq(societyMembers.societyId, auth.societyId),
          inArray(societyMembers.role, [...COMMITTEE_ROLES]),
        ),
      );
    if (committeeCount.length <= 1) {
      return c.json(
        { error: "CONFLICT", message: "Assign another committee member before stepping down the last admin" },
        409,
      );
    }
  }

  await db
    .update(societyMembers)
    .set({ role: nextRole })
    .where(eq(societyMembers.id, target.id));

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "committee.role_change",
    entity: "society_member",
    entityId: target.id,
    diff: { actorRole: auth.role, oldRole: target.role, newRole: nextRole },
  });

  return c.json({ ok: true, role: nextRole });
});

/* ---------------- NOTIFICATIONS INBOX ---------------- */

directoryRoutes.get("/notifications", async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const isCommittee = COMMITTEE_ROLES.includes(auth.role);

  const [allNotices, myNoticeInvRows] = await Promise.all([
    db
      .select({
        id: notices.id,
        title: notices.title,
        category: notices.category,
        audience: notices.audience,
        publishedBy: notices.publishedBy,
        expiresAt: notices.expiresAt,
        publishedAt: notices.publishedAt,
      })
      .from(notices)
      .where(and(eq(notices.societyId, auth.societyId), isNull(notices.deletedAt)))
      .orderBy(desc(notices.publishedAt))
      .limit(40),
    db
      .select({ noticeId: noticeInvitees.noticeId })
      .from(noticeInvitees)
      .where(and(eq(noticeInvitees.societyId, auth.societyId), eq(noticeInvitees.userId, auth.sub))),
  ]);

  const myNoticeInvSet = new Set(myNoticeInvRows.map((i) => i.noticeId));
  const NOTICE_COMMITTEE_ROLES: readonly string[] = ["chairman", "treasurer", "secretary", "committee"];
  const todayIst = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
  const activeNotices = allNotices
    .filter((n) => {
      if (n.expiresAt && n.expiresAt < todayIst) return false;
      if (n.audience === "all") return true;
      if (n.audience === "committee") return NOTICE_COMMITTEE_ROLES.includes(auth.role);
      if (n.audience === "owners") return auth.role !== "tenant";
      if (n.audience === "tenants") return auth.role === "tenant" || auth.role === "chairman" || auth.role === "secretary";
      return myNoticeInvSet.has(n.id) || n.publishedBy === auth.sub || auth.role === "chairman" || auth.role === "secretary";
    })
    .slice(0, 15);

  const readRows = await db
    .select({ noticeId: noticeReads.noticeId })
    .from(noticeReads)
    .where(and(eq(noticeReads.societyId, auth.societyId), eq(noticeReads.userId, auth.sub)));
  const readSet = new Set(readRows.map((r) => r.noticeId));

  const items: Array<{
    id: string;
    refId?: string;
    type: "notice" | "payment" | "complaint" | "bill" | "meeting" | "document";
    title: string;
    subtitle: string;
    to: string;
    unread: boolean;
    createdAt: string;
  }> = [];

  for (const n of activeNotices) {
    items.push({
      id: `notice-${n.id}`,
      refId: n.id,
      type: "notice",
      title: n.title,
      subtitle: `Notice · ${n.category}`,
      to: "/notices",
      unread: !readSet.has(n.id),
      createdAt: n.publishedAt,
    });
  }

  if (auth.flatId) {
    const unpaidFlatBills = await db
      .select({
        id: bills.id,
        period: bills.period,
        totalPaise: bills.totalPaise,
        arrearsPaise: bills.arrearsPaise,
        interestPaise: bills.interestPaise,
        paidPaise: bills.paidPaise,
        dueDate: bills.dueDate,
        createdAt: bills.createdAt,
      })
      .from(bills)
      .where(
        and(
          eq(bills.societyId, auth.societyId),
          eq(bills.flatId, auth.flatId),
          inArray(bills.status, ["issued", "part_paid", "overdue"]),
        ),
      )
      .orderBy(desc(bills.createdAt))
      .limit(5);

    for (const b of unpaidFlatBills) {
      const due = Math.max(0, b.totalPaise + b.arrearsPaise + b.interestPaise - b.paidPaise);
      if (due === 0) continue;
      items.push({
        id: `bill-${b.id}`,
        refId: b.id,
        type: "bill",
        title: `Maintenance bill for ${b.period}`,
        subtitle: `₹${(due / 100).toLocaleString("en-IN")} due by ${b.dueDate}`,
        to: "/billing",
        unread: true,
        createdAt: b.createdAt,
      });
    }
  }

  if (isCommittee) {
    const pendingPayments = await db
      .select({
        id: payments.id,
        amountPaise: payments.amountPaise,
        flatNo: flats.flatNo,
        createdAt: payments.createdAt,
      })
      .from(payments)
      .innerJoin(flats, eq(payments.flatId, flats.id))
      .where(and(eq(payments.societyId, auth.societyId), eq(payments.status, "submitted")))
      .orderBy(desc(payments.createdAt))
      .limit(10);

    for (const p of pendingPayments) {
      items.push({
        id: `pay-${p.id}`,
        type: "payment",
        title: `Verify payment from Flat ${p.flatNo}`,
        subtitle: `₹${(p.amountPaise / 100).toLocaleString("en-IN")} awaiting approval`,
        to: "/billing",
        unread: true,
        createdAt: p.createdAt,
      });
    }

    const openComplaints = await db
      .select({
        id: complaints.id,
        title: complaints.title,
        createdAt: complaints.createdAt,
      })
      .from(complaints)
      .where(and(eq(complaints.societyId, auth.societyId), eq(complaints.status, "open")))
      .orderBy(desc(complaints.createdAt))
      .limit(5);

    for (const comp of openComplaints) {
      items.push({
        id: `comp-${comp.id}`,
        type: "complaint",
        title: comp.title,
        subtitle: "Open complaint",
        to: "/complaints",
        unread: true,
        createdAt: comp.createdAt,
      });
    }
  }

  // Resident's own complaint status updates (in_progress / resolved / closed)
  const myUpdatedComplaints = await db
    .select({
      id: complaints.id,
      title: complaints.title,
      status: complaints.status,
      updatedAt: complaints.updatedAt,
    })
    .from(complaints)
    .where(
      and(
        eq(complaints.societyId, auth.societyId),
        eq(complaints.createdBy, auth.sub),
        sql`${complaints.status} != 'open'`,
      ),
    )
    .orderBy(desc(complaints.updatedAt))
    .limit(5);

  for (const comp of myUpdatedComplaints) {
    items.push({
      id: `comp-upd-${comp.id}-${comp.status}`,
      type: "complaint",
      title: comp.title,
      subtitle: `Complaint ${comp.status.replace("_", " ")}`,
      to: "/complaints",
      unread: true,
      createdAt: comp.updatedAt,
    });
  }

  // Meetings filtered strictly by audience (tenants never see meetings)
  if (auth.role !== "tenant") {
    const [recentMeetings, myMeetingInvRows] = await Promise.all([
      db
        .select({
          id: meetings.id,
          title: meetings.title,
          meetingType: meetings.meetingType,
          meetingDate: meetings.meetingDate,
          meetingTime: meetings.meetingTime,
          status: meetings.status,
          audience: meetings.audience,
          createdBy: meetings.createdBy,
          createdAt: meetings.createdAt,
        })
        .from(meetings)
        .where(
          and(
            eq(meetings.societyId, auth.societyId),
            sql`${meetings.status} != 'cancelled'`,
          ),
        )
        .orderBy(desc(meetings.createdAt))
        .limit(15),
      db
        .select({ meetingId: meetingInvitees.meetingId, seenAt: meetingInvitees.seenAt })
        .from(meetingInvitees)
        .where(and(eq(meetingInvitees.societyId, auth.societyId), eq(meetingInvitees.userId, auth.sub))),
    ]);
    const myMeetingInvSet = new Set(myMeetingInvRows.map((r) => r.meetingId));
    const seenMeetingSet = new Set(myMeetingInvRows.filter((r) => r.seenAt).map((r) => r.meetingId));
    const visibleMeetings = recentMeetings
      .filter((m) => {
        if (m.audience === "all") return true;
        if (m.audience === "committee") return NOTICE_COMMITTEE_ROLES.includes(auth.role);
        return (
          myMeetingInvSet.has(m.id) ||
          m.createdBy === auth.sub ||
          auth.role === "chairman" ||
          auth.role === "secretary"
        );
      })
      .slice(0, 5);

    for (const m of visibleMeetings) {
      items.push({
        id: `meeting-${m.id}`,
        refId: m.id,
        type: "meeting",
        title: m.title,
        subtitle: `${m.meetingType.toUpperCase()} · ${m.meetingDate}${m.meetingTime ? ` ${m.meetingTime}` : ""}`,
        to: "/meetings",
        unread: !seenMeetingSet.has(m.id) && m.createdBy !== auth.sub,
        createdAt: m.createdAt,
      });
    }
  }

  // Document requests: committee sees pending/reviewed (+ approved awaiting PDF for chairman)
  if (auth.role === "chairman" || auth.role === "secretary" || auth.role === "treasurer") {
    const docStatuses =
      auth.role === "chairman" ? ["pending_review", "reviewed", "approved"] : ["pending_review", "reviewed"];
    const pendingDocs = await db
      .select({
        id: documentRequests.id,
        docType: documentRequests.docType,
        status: documentRequests.status,
        referenceNo: documentRequests.referenceNo,
        reservedRefNo: documentRequests.reservedRefNo,
        flatNo: flats.flatNo,
        updatedAt: documentRequests.updatedAt,
      })
      .from(documentRequests)
      .leftJoin(flats, eq(documentRequests.flatId, flats.id))
      .where(
        and(
          eq(documentRequests.societyId, auth.societyId),
          inArray(documentRequests.status, docStatuses),
          sql`${documentRequests.requestedBy} != ${auth.sub}`,
        ),
      )
      .orderBy(desc(documentRequests.updatedAt))
      .limit(5);

    for (const d of pendingDocs) {
      const statusLabel =
        d.status === "pending_review"
          ? "Pending review"
          : d.status === "reviewed"
            ? "Ready for approval"
            : "Approved (PDF pending)";
      items.push({
        id: `doc-q-${d.id}-${d.status}`,
        refId: d.id,
        type: "document",
        title: `Doc request: ${d.docType.replace(/_/g, " ")}${d.flatNo ? ` · Flat ${d.flatNo}` : ""}`,
        subtitle: statusLabel,
        to: "/documents",
        unread: true,
        createdAt: d.updatedAt,
      });
    }
  }

  // Requester's own document request updates
  const myDocs = await db
    .select({
      id: documentRequests.id,
      docType: documentRequests.docType,
      status: documentRequests.status,
      referenceNo: documentRequests.referenceNo,
      reservedRefNo: documentRequests.reservedRefNo,
      updatedAt: documentRequests.updatedAt,
    })
    .from(documentRequests)
    .where(
      and(
        eq(documentRequests.societyId, auth.societyId),
        eq(documentRequests.requestedBy, auth.sub),
        inArray(documentRequests.status, ["changes_requested", "reviewed", "approved", "issued", "rejected", "cancelled"]),
      ),
    )
    .orderBy(desc(documentRequests.updatedAt))
    .limit(5);

  for (const d of myDocs) {
    const ref = d.referenceNo || d.reservedRefNo;
    items.push({
      id: `doc-my-${d.id}-${d.status}`,
      refId: d.id,
      type: "document",
      title: `Your letter: ${d.docType.replace(/_/g, " ")}`,
      subtitle: `${d.status.replace(/_/g, " ")}${ref ? ` · ${ref}` : ""}`,
      to: "/documents",
      unread:
        d.status === "changes_requested" ||
        d.status === "approved" ||
        d.status === "issued" ||
        d.status === "rejected" ||
        d.status === "cancelled",
      createdAt: d.updatedAt,
    });
  }

  items.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const unreadCount = items.filter((i) => i.unread).length;

  return c.json({ items: items.slice(0, 20), unreadCount });
});

directoryRoutes.post("/notifications/mark-read", async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const now = nowIso();

  const allNotices = await db
    .select({ id: notices.id })
    .from(notices)
    .where(and(eq(notices.societyId, auth.societyId), isNull(notices.deletedAt)));

  for (const n of allNotices) {
    await db
      .insert(noticeReads)
      .values({
        societyId: auth.societyId,
        noticeId: n.id,
        userId: auth.sub,
        readAt: now,
      })
      .onConflictDoNothing();
  }

  return c.json({ ok: true });
});

/* ---------------- WEB PUSH (VAPID) SUBSCRIPTIONS ---------------- */

directoryRoutes.get("/push/vapid-key", async (c) => {
  return c.json({
    publicKey: c.env.VAPID_PUBLIC_KEY || null,
    configured: Boolean(c.env.VAPID_PUBLIC_KEY && c.env.VAPID_PRIVATE_KEY),
  });
});

directoryRoutes.post("/push/subscribe", async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    endpoint?: string;
    keys?: { p256dh?: string; auth?: string };
  }>();

  const endpoint = body.endpoint?.trim();
  const p256dh = body.keys?.p256dh?.trim();
  const authKey = body.keys?.auth?.trim();

  if (!endpoint || !p256dh || !authKey) {
    return c.json(
      { error: "BAD_REQUEST", message: "endpoint and keys (p256dh, auth) are required" },
      400,
    );
  }
  try {
    const parsedUrl = new URL(endpoint);
    const host = parsedUrl.hostname.toLowerCase();
    const allowedPushHost =
      host === "fcm.googleapis.com" ||
      host === "updates.push.services.mozilla.com" ||
      host === "push.services.mozilla.com" ||
      host.endsWith(".push.apple.com") ||
      host.endsWith(".notify.windows.com") ||
      host.endsWith(".push.microsoft.com");
    if (parsedUrl.protocol !== "https:" || !allowedPushHost) {
      return c.json({ error: "BAD_REQUEST", message: "Unsupported push subscription endpoint host" }, 400);
    }
  } catch {
    return c.json({ error: "BAD_REQUEST", message: "Invalid push subscription endpoint URL" }, 400);
  }

  const db = drizzle(c.env.DB);
  const [existingSub] = await db
    .select({ userId: pushSubscriptions.userId })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.endpoint, endpoint))
    .limit(1);
  if (existingSub && existingSub.userId !== auth.sub) {
    return c.json({ error: "FORBIDDEN", message: "Push endpoint belongs to another user" }, 403);
  }
  const now = nowIso();
  const ua = c.req.header("user-agent")?.slice(0, 200) || null;

  await db
    .insert(pushSubscriptions)
    .values({
      id: newId(),
      societyId: auth.societyId,
      userId: auth.sub,
      endpoint,
      p256dh,
      auth: authKey,
      userAgent: ua,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: {
        societyId: auth.societyId,
        userId: auth.sub,
        p256dh,
        auth: authKey,
        userAgent: ua,
        updatedAt: now,
      },
    });

  return c.json({ ok: true }, 201);
});

directoryRoutes.post("/push/unsubscribe", async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{ endpoint?: string }>();
  if (!body.endpoint?.trim()) {
    return c.json({ error: "BAD_REQUEST", message: "endpoint is required" }, 400);
  }
  const db = drizzle(c.env.DB);
  await db
    .delete(pushSubscriptions)
    .where(
      and(
        eq(pushSubscriptions.societyId, auth.societyId),
        eq(pushSubscriptions.userId, auth.sub),
        eq(pushSubscriptions.endpoint, body.endpoint.trim()),
      ),
    );
  return c.json({ ok: true });
});

directoryRoutes.post("/push/test", async (c) => {
  const auth = c.get("auth");
  const result = await sendPushToUsers(c.env, auth.societyId, [auth.sub], {
    title: "Society Portal Alerts Active",
    body: "You will now receive lock-screen alerts for bills, receipts, and notices.",
    url: "/dashboard",
    tag: "test-push",
  });
  return c.json(result);
});

/* ---------------- SOCIETY SUPPORT INBOX (COMMITTEE -> SUPERADMIN) ---------------- */

directoryRoutes.get("/support", requireRole(...COMMITTEE_ROLES), async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const rows = await db
    .select({
      id: supportTickets.id,
      subject: supportTickets.subject,
      message: supportTickets.message,
      priority: supportTickets.priority,
      status: supportTickets.status,
      adminReply: supportTickets.adminReply,
      repliedAt: supportTickets.repliedAt,
      createdAt: supportTickets.createdAt,
      senderName: users.name,
    })
    .from(supportTickets)
    .innerJoin(users, eq(supportTickets.userId, users.id))
    .where(eq(supportTickets.societyId, auth.societyId))
    .orderBy(desc(supportTickets.createdAt))
    .limit(50);

  return c.json({ tickets: rows });
});

directoryRoutes.post("/support", requireRole(...COMMITTEE_ROLES), async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    subject?: string;
    message?: string;
    priority?: "normal" | "urgent";
  }>();

  const subject = body.subject?.trim();
  const message = body.message?.trim();
  if (!subject || !message) {
    return c.json({ error: "BAD_REQUEST", message: "subject and message are required" }, 400);
  }

  const db = drizzle(c.env.DB);
  const id = newId();
  const now = nowIso();
  await db.insert(supportTickets).values({
    id,
    societyId: auth.societyId,
    userId: auth.sub,
    subject,
    message,
    priority: body.priority === "urgent" ? "urgent" : "normal",
    status: "open",
    createdAt: now,
    updatedAt: now,
  });

  const [created] = await db
    .select()
    .from(supportTickets)
    .where(eq(supportTickets.id, id))
    .limit(1);
  return c.json({ ticket: created }, 201);
});

directoryRoutes.get("/support/:id/messages", requireRole(...COMMITTEE_ROLES), async (c) => {
  const auth = c.get("auth");
  const ticketId = c.req.param("id");
  const db = drizzle(c.env.DB);

  const [ticket] = await db
    .select()
    .from(supportTickets)
    .where(and(eq(supportTickets.societyId, auth.societyId), eq(supportTickets.id, ticketId)))
    .limit(1);

  if (!ticket) {
    return c.json({ error: "NOT_FOUND", message: "Ticket not found" }, 404);
  }

  const messages = await db
    .select({
      id: supportMessages.id,
      senderId: supportMessages.senderId,
      senderRole: supportMessages.senderRole,
      senderName: users.name,
      message: supportMessages.message,
      createdAt: supportMessages.createdAt,
    })
    .from(supportMessages)
    .innerJoin(users, eq(supportMessages.senderId, users.id))
    .where(eq(supportMessages.ticketId, ticketId))
    .orderBy(asc(supportMessages.createdAt));

  return c.json({ ticket, messages });
});

directoryRoutes.post("/support/:id/messages", requireRole(...COMMITTEE_ROLES), async (c) => {
  const auth = c.get("auth");
  const ticketId = c.req.param("id");
  const body = await c.req.json<{ message?: string }>();
  const message = body.message?.trim();
  if (!message) {
    return c.json({ error: "BAD_REQUEST", message: "message is required" }, 400);
  }

  const db = drizzle(c.env.DB);
  const [ticket] = await db
    .select()
    .from(supportTickets)
    .where(and(eq(supportTickets.societyId, auth.societyId), eq(supportTickets.id, ticketId)))
    .limit(1);

  if (!ticket) {
    return c.json({ error: "NOT_FOUND", message: "Ticket not found" }, 404);
  }

  const now = nowIso();
  const id = newId();
  await db.batch([
    db.insert(supportMessages).values({
      id,
      ticketId,
      senderId: auth.sub,
      senderRole: "society",
      message,
      createdAt: now,
    }),
    db
      .update(supportTickets)
      .set({
        status: ticket.status === "resolved" ? "open" : ticket.status,
        updatedAt: now,
      })
      .where(eq(supportTickets.id, ticketId)),
  ]);

  return c.json({ ok: true, id }, 201);
});

/* ---------------- AUDIT LOG (COMMITTEE VIEW) ---------------- */

directoryRoutes.get("/audit-log", requireRole(...COMMITTEE_ROLES), async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const rows = await db
    .select({
      id: auditLog.id,
      action: auditLog.action,
      entity: auditLog.entity,
      entityId: auditLog.entityId,
      diffJson: auditLog.diffJson,
      createdAt: auditLog.createdAt,
      actorName: users.name,
    })
    .from(auditLog)
    .innerJoin(users, eq(auditLog.userId, users.id))
    .where(eq(auditLog.societyId, auth.societyId))
    .orderBy(desc(auditLog.createdAt))
    .limit(100);

  return c.json({ logs: rows });
});
