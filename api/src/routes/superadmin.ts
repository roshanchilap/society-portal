import { and, asc, count, desc, eq, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import {
  auditLog,
  bills,
  complaints,
  expenses,
  flats,
  notices,
  payments,
  societies,
  societyMembers,
  supportMessages,
  supportTickets,
  users,
} from "../db/schema";
import { writeAuditLog } from "../lib/audit";
import { generateTempPassword, hashPassword } from "../lib/crypto";
import { newId, nowIso } from "../lib/ids";
import { buildPaginationMeta, parsePagination } from "../lib/pagination";
import { INVALID_MOBILE_MSG, normalizeIndianMobile } from "../lib/phone";
import { getLimitsForPlan } from "../lib/plans";
import { requireAuth, requireRole } from "../middleware/auth";
import type { AppVariables, Env } from "../types";

export const superadminRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

superadminRoutes.use("*", requireAuth, requireRole("superadmin"));

superadminRoutes.get("/societies", async (c) => {
  const db = drizzle(c.env.DB);
  const allSocieties = await db
    .select()
    .from(societies)
    .orderBy(desc(societies.createdAt));

  const flatCounts = await db
    .select({
      societyId: flats.societyId,
      count: sql<number>`count(*)`,
    })
    .from(flats)
    .where(isNull(flats.deletedAt))
    .groupBy(flats.societyId);

  const memberCounts = await db
    .select({
      societyId: societyMembers.societyId,
      count: sql<number>`count(*)`,
    })
    .from(societyMembers)
    .groupBy(societyMembers.societyId);

  const chairmanRows = await db
    .select({
      societyId: societyMembers.societyId,
      memberId: societyMembers.id,
      name: users.name,
      mobile: users.mobile,
    })
    .from(societyMembers)
    .innerJoin(users, eq(societyMembers.userId, users.id))
    .where(eq(societyMembers.role, "chairman"));

  const flatMap = new Map(flatCounts.map((r) => [r.societyId, Number(r.count)]));
  const memberMap = new Map(memberCounts.map((r) => [r.societyId, Number(r.count)]));

  const [billCounts, expenseCounts, ticketCounts] = await Promise.all([
    db
      .select({ societyId: bills.societyId, count: sql<number>`count(*)` })
      .from(bills)
      .groupBy(bills.societyId),
    db
      .select({ societyId: expenses.societyId, count: sql<number>`count(*)` })
      .from(expenses)
      .groupBy(expenses.societyId),
    db
      .select({ societyId: supportTickets.societyId, count: sql<number>`count(*)` })
      .from(supportTickets)
      .where(eq(supportTickets.status, "open"))
      .groupBy(supportTickets.societyId),
  ]);

  const billMap = new Map(billCounts.map((r) => [r.societyId, Number(r.count)]));
  const expenseMap = new Map(expenseCounts.map((r) => [r.societyId, Number(r.count)]));
  const ticketMap = new Map(ticketCounts.map((r) => [r.societyId, Number(r.count)]));

  const chairMap = new Map<string, Array<{ memberId: string; name: string; mobile: string }>>();
  for (const ch of chairmanRows) {
    const list = chairMap.get(ch.societyId) ?? [];
    list.push({ memberId: ch.memberId, name: ch.name, mobile: ch.mobile });
    chairMap.set(ch.societyId, list);
  }

  return c.json({
    societies: allSocieties.map((s) => ({
      ...s,
      flatCount: flatMap.get(s.id) ?? 0,
      memberCount: memberMap.get(s.id) ?? 0,
      billCount: billMap.get(s.id) ?? 0,
      expenseCount: expenseMap.get(s.id) ?? 0,
      openTicketCount: ticketMap.get(s.id) ?? 0,
      planLimits: getLimitsForPlan(s.plan),
      chairmen: chairMap.get(s.id) ?? [],
    })),
  });
});

superadminRoutes.post("/societies", async (c) => {
  const body = await c.req.json<{
    slug?: string;
    name?: string;
    address?: string;
    city?: string;
    registrationNo?: string;
    upiId?: string;
    plan?: string;
    chairmanName?: string;
    chairmanMobile?: string;
    chairmanPassword?: string;
    chairmanFlatNo?: string;
  }>();

  const slug = body.slug?.trim().toLowerCase();
  const name = body.name?.trim();
  const chairmanName = body.chairmanName?.trim();
  const chairmanMobile = normalizeIndianMobile(body.chairmanMobile);

  if (!chairmanMobile) {
    return c.json({ error: "BAD_REQUEST", message: INVALID_MOBILE_MSG }, 400);
  }
  if (!slug || !name || !chairmanName) {
    return c.json(
      {
        error: "BAD_REQUEST",
        message: "slug, name and chairmanName are required",
      },
      400,
    );
  }

  const db = drizzle(c.env.DB);
  const [existing] = await db
    .select({ id: societies.id })
    .from(societies)
    .where(eq(societies.slug, slug))
    .limit(1);

  if (existing) {
    return c.json({ error: "CONFLICT", message: "Society slug already exists" }, 409);
  }

  const now = nowIso();
  const societyId = newId();
  await db.insert(societies).values({
    id: societyId,
    slug,
    name,
    address: body.address?.trim() || "",
    city: body.city?.trim() || "",
    registrationNo: body.registrationNo?.trim() || null,
    upiId: body.upiId?.trim() || null,
    plan: body.plan || "starter",
    status: "active",
    settingsJson: "{}",
    createdAt: now,
  });

  const [existingUser] = await db
    .select()
    .from(users)
    .where(eq(users.mobile, chairmanMobile))
    .limit(1);
  const userId = existingUser ? existingUser.id : newId();

  let initialPassword: string | null = null;
  if (!existingUser) {
    const rawPass =
      body.chairmanPassword?.trim() ||
      Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) =>
        "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789"[b % 55],
      ).join("");
    initialPassword = rawPass;
    const passwordHash = await hashPassword(rawPass);
    await db.insert(users).values({
      id: userId,
      mobile: chairmanMobile,
      name: chairmanName,
      passwordHash,
      mustChangePassword: true,
      status: "active",
      createdAt: now,
    });
  }

  let chairmanFlatId: string | null = null;
  const flatNo = body.chairmanFlatNo?.trim();
  if (flatNo) {
    chairmanFlatId = newId();
    await db.insert(flats).values({
      id: chairmanFlatId,
      societyId,
      buildingId: null,
      flatNo,
      floor: 1,
      type: "2BHK",
      areaSqft: 0,
      parkingSlots: 0,
      status: "occupied",
    });
  }

  await db.insert(societyMembers).values({
    id: newId(),
    societyId,
    userId,
    flatId: chairmanFlatId,
    role: "chairman",
    isPrimary: Boolean(chairmanFlatId),
    validFrom: now,
    directoryOptIn: true,
  });

  const [created] = await db.select().from(societies).where(eq(societies.id, societyId)).limit(1);
  await writeAuditLog(db, {
    societyId,
    userId: c.get("auth").sub,
    action: "society.create",
    entity: "society",
    entityId: societyId,
    diff: { name: created.name, slug: created.slug, plan: created.plan },
  });

  return c.json(
    { society: created, existingUserLinked: Boolean(existingUser), initialPassword },
    201,
  );
});

superadminRoutes.patch("/societies/:id", async (c) => {
  const societyId = c.req.param("id");
  const body = await c.req.json<{
    status?: "trial" | "active" | "suspended";
    plan?: "starter" | "growth" | "large";
    recoveryChairmanMobile?: string;
    recoveryChairmanName?: string;
    recoveryChairmanPassword?: string;
  }>();

  const db = drizzle(c.env.DB);
  const [existing] = await db
    .select()
    .from(societies)
    .where(eq(societies.id, societyId))
    .limit(1);

  if (!existing) {
    return c.json({ error: "NOT_FOUND", message: "Society not found" }, 404);
  }

  if (body.status || body.plan) {
    await db
      .update(societies)
      .set({
        status: body.status ?? existing.status,
        plan: body.plan ?? existing.plan,
      })
      .where(eq(societies.id, societyId));

    if (body.status && body.status !== existing.status) {
      await writeAuditLog(db, {
        societyId,
        userId: c.get("auth").sub,
        action: body.status === "suspended" ? "society.suspend" : "society.activate",
        entity: "society",
        entityId: societyId,
        diff: { name: existing.name, slug: existing.slug, status: body.status },
      });
    }
    if (body.plan && body.plan !== existing.plan) {
      await writeAuditLog(db, {
        societyId,
        userId: c.get("auth").sub,
        action: "society.plan_change",
        entity: "society",
        entityId: societyId,
        diff: { name: existing.name, slug: existing.slug, plan: body.plan },
      });
    }
  }

  // Emergency Chairman recovery / assignment
  let tempPassword: string | null = null;
  if (body.recoveryChairmanMobile?.trim() && body.recoveryChairmanName?.trim()) {
    const mobile = normalizeIndianMobile(body.recoveryChairmanMobile);
    if (!mobile) {
      return c.json({ error: "BAD_REQUEST", message: INVALID_MOBILE_MSG }, 400);
    }
    const name = body.recoveryChairmanName.trim();
    const now = nowIso();

    const [existingUser] = await db.select().from(users).where(eq(users.mobile, mobile)).limit(1);
    const userId = existingUser ? existingUser.id : newId();

    if (!existingUser) {
      const rawPass = body.recoveryChairmanPassword?.trim() || generateTempPassword();
      if (!body.recoveryChairmanPassword?.trim()) tempPassword = rawPass;
      await db.insert(users).values({
        id: userId,
        mobile,
        name,
        passwordHash: await hashPassword(rawPass),
        mustChangePassword: true,
        status: "active",
        createdAt: now,
      });
    } else {
      const rawPass = body.recoveryChairmanPassword?.trim() || generateTempPassword();
      if (!body.recoveryChairmanPassword?.trim()) tempPassword = rawPass;
      await db
        .update(users)
        .set({
          passwordHash: await hashPassword(rawPass),
          tokenVersion: sql`${users.tokenVersion} + 1`,
          mustChangePassword: true,
        })
        .where(eq(users.id, userId));
    }

    await writeAuditLog(db, {
      societyId,
      userId: c.get("auth").sub,
      action: "superadmin.chairman_recovery",
      entity: "user",
      entityId: userId,
      diff: { mobile, name, createdNewUser: !existingUser },
    });

    const [existingMember] = await db
      .select()
      .from(societyMembers)
      .where(and(eq(societyMembers.societyId, societyId), eq(societyMembers.userId, userId)))
      .limit(1);

    if (existingMember) {
      await db
        .update(societyMembers)
        .set({ role: "chairman", validTo: null })
        .where(eq(societyMembers.id, existingMember.id));
    } else {
      await db.insert(societyMembers).values({
        id: newId(),
        societyId,
        userId,
        flatId: null,
        role: "chairman",
        isPrimary: false,
        validFrom: now,
        directoryOptIn: true,
      });
    }
  }

  const [updated] = await db.select().from(societies).where(eq(societies.id, societyId)).limit(1);
  return c.json({ society: updated, tempPassword });
});

superadminRoutes.delete("/societies/:id", async (c) => {
  const societyId = c.req.param("id");
  const body = await c.req.json<{ confirmSlug?: string }>().catch(() => ({} as { confirmSlug?: string }));
  const db = drizzle(c.env.DB);

  const [existing] = await db
    .select()
    .from(societies)
    .where(eq(societies.id, societyId))
    .limit(1);

  if (!existing) {
    return c.json({ error: "NOT_FOUND", message: "Society not found" }, 404);
  }
  if ((body.confirmSlug || "").trim().toLowerCase() !== existing.slug.toLowerCase()) {
    return c.json(
      { error: "BAD_REQUEST", message: `Type "${existing.slug}" to confirm society deletion.` },
      400,
    );
  }

  await db.delete(societies).where(eq(societies.id, societyId));
  await writeAuditLog(db, {
    societyId: null,
    userId: c.get("auth").sub,
    action: "society.delete",
    entity: "society",
    entityId: societyId,
    diff: { name: existing.name, slug: existing.slug },
  });

  return c.json({ ok: true });
});

superadminRoutes.get("/societies/:id/export", async (c) => {
  const societyId = c.req.param("id");
  const db = drizzle(c.env.DB);

  const [society] = await db.select().from(societies).where(eq(societies.id, societyId)).limit(1);
  if (!society) {
    return c.json({ error: "NOT_FOUND", message: "Society not found" }, 404);
  }

  const [socFlats, socMembers, socBills, socPayments, socNotices, socComplaints] = await Promise.all([
    db.select().from(flats).where(eq(flats.societyId, societyId)),
    db.select().from(societyMembers).where(eq(societyMembers.societyId, societyId)),
    db.select().from(bills).where(eq(bills.societyId, societyId)),
    db.select().from(payments).where(eq(payments.societyId, societyId)),
    db.select().from(notices).where(eq(notices.societyId, societyId)),
    db.select().from(complaints).where(eq(complaints.societyId, societyId)),
  ]);

  return c.json({
    exportedAt: nowIso(),
    society,
    flats: socFlats,
    members: socMembers,
    bills: socBills,
    payments: socPayments,
    notices: socNotices,
    complaints: socComplaints,
  });
});

superadminRoutes.get("/support", async (c) => {
  const db = drizzle(c.env.DB);
  const { page, limit, offset } = parsePagination(c, 25, 100, 100);
  const status = c.req.query("status")?.trim();

  const whereClause = status && status !== "all" ? eq(supportTickets.status, status) : undefined;

  const [[countRow], rows] = await Promise.all([
    whereClause
      ? db.select({ total: count() }).from(supportTickets).where(whereClause)
      : db.select({ total: count() }).from(supportTickets),
    db
      .select({
        id: supportTickets.id,
        societyId: supportTickets.societyId,
        societyName: societies.name,
        societySlug: societies.slug,
        senderName: users.name,
        senderMobile: users.mobile,
        subject: supportTickets.subject,
        message: supportTickets.message,
        priority: supportTickets.priority,
        status: supportTickets.status,
        adminReply: supportTickets.adminReply,
        repliedAt: supportTickets.repliedAt,
        createdAt: supportTickets.createdAt,
      })
      .from(supportTickets)
      .innerJoin(societies, eq(supportTickets.societyId, societies.id))
      .innerJoin(users, eq(supportTickets.userId, users.id))
      .where(whereClause)
      .orderBy(desc(supportTickets.createdAt))
      .limit(limit)
      .offset(offset),
  ]);

  return c.json({
    tickets: rows,
    pagination: buildPaginationMeta(page, limit, Number(countRow?.total ?? 0)),
  });
});

superadminRoutes.patch("/support/:id", async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<{
    status?: "open" | "in_progress" | "resolved";
    adminReply?: string;
  }>();

  const db = drizzle(c.env.DB);
  const [existing] = await db
    .select()
    .from(supportTickets)
    .where(eq(supportTickets.id, id))
    .limit(1);

  if (!existing) {
    return c.json({ error: "NOT_FOUND", message: "Ticket not found" }, 404);
  }

  const now = nowIso();
  await db
    .update(supportTickets)
    .set({
      status: body.status ?? existing.status,
      adminReply: body.adminReply !== undefined ? body.adminReply.trim() || null : existing.adminReply,
      repliedBy: body.adminReply !== undefined ? auth.sub : existing.repliedBy,
      repliedAt: body.adminReply !== undefined ? now : existing.repliedAt,
      updatedAt: now,
    })
    .where(eq(supportTickets.id, id));

  const [updated] = await db
    .select()
    .from(supportTickets)
    .where(eq(supportTickets.id, id))
    .limit(1);
  return c.json({ ticket: updated });
});

superadminRoutes.get("/support/:id/messages", async (c) => {
  const ticketId = c.req.param("id");
  const db = drizzle(c.env.DB);
  const [ticket] = await db
    .select()
    .from(supportTickets)
    .where(eq(supportTickets.id, ticketId))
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

superadminRoutes.post("/support/:id/messages", async (c) => {
  const auth = c.get("auth");
  const ticketId = c.req.param("id");
  const body = await c.req.json<{
    message?: string;
    status?: "open" | "in_progress" | "resolved";
  }>();
  const message = body.message?.trim();
  if (!message && !body.status) {
    return c.json({ error: "BAD_REQUEST", message: "message or status is required" }, 400);
  }

  const db = drizzle(c.env.DB);
  const [ticket] = await db
    .select()
    .from(supportTickets)
    .where(eq(supportTickets.id, ticketId))
    .limit(1);
  if (!ticket) {
    return c.json({ error: "NOT_FOUND", message: "Ticket not found" }, 404);
  }

  const now = nowIso();
  if (message) {
    await db.insert(supportMessages).values({
      id: newId(),
      ticketId,
      senderId: auth.sub,
      senderRole: "superadmin",
      message,
      createdAt: now,
    });
  }

  await db
    .update(supportTickets)
    .set({
      status: body.status ?? (ticket.status === "open" ? "in_progress" : ticket.status),
      ...(message ? { adminReply: message, repliedBy: auth.sub, repliedAt: now } : {}),
      updatedAt: now,
    })
    .where(eq(supportTickets.id, ticketId));

  return c.json({ ok: true }, 201);
});

superadminRoutes.get("/audit-log", async (c) => {
  const societyId = c.req.query("societyId")?.trim();
  const db = drizzle(c.env.DB);
  const { page, limit, offset } = parsePagination(c, 30, 150, 150);

  const whereClause = societyId ? eq(auditLog.societyId, societyId) : undefined;

  const [[countRow], rows] = await Promise.all([
    whereClause
      ? db.select({ total: count() }).from(auditLog).where(whereClause)
      : db.select({ total: count() }).from(auditLog),
    db
      .select({
        id: auditLog.id,
        societyId: auditLog.societyId,
        societyName: societies.name,
        societySlug: societies.slug,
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
      .leftJoin(societies, eq(auditLog.societyId, societies.id))
      .leftJoin(
        societyMembers,
        and(eq(societyMembers.societyId, auditLog.societyId), eq(societyMembers.userId, auditLog.userId)),
      )
      .where(whereClause)
      .orderBy(desc(auditLog.createdAt))
      .limit(limit)
      .offset(offset),
  ]);

  return c.json({
    logs: rows,
    pagination: buildPaginationMeta(page, limit, Number(countRow?.total ?? 0)),
  });
});
