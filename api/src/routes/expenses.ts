import { and, count, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import {
  bills,
  complaints,
  expenses,
  flats,
  notices,
  payments,
  societies,
  societyMembers,
  users,
  vendors,
} from "../db/schema";
import { writeAuditLog } from "../lib/audit";
import { isPeriodClosed } from "../lib/billing";
import { newId, nowIso } from "../lib/ids";
import { buildPaginationMeta, parsePagination } from "../lib/pagination";
import { requireAuth, requireRole } from "../middleware/auth";
import { COMMITTEE_ROLES, type AppVariables, type Env } from "../types";

export const expenseRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

expenseRoutes.use("*", requireAuth, requireRole(...COMMITTEE_ROLES));

/* ---------------- VENDORS ---------------- */

expenseRoutes.get("/vendors", async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const { page, limit, offset } = parsePagination(c, 12, 100, 100);
  const whereClause = eq(vendors.societyId, auth.societyId);

  const [[countRow], rows] = await Promise.all([
    db.select({ total: count() }).from(vendors).where(whereClause),
    db
      .select()
      .from(vendors)
      .where(whereClause)
      .orderBy(vendors.name)
      .limit(limit)
      .offset(offset),
  ]);

  return c.json({
    vendors: rows,
    pagination: buildPaginationMeta(page, limit, Number(countRow?.total ?? 0)),
  });
});

expenseRoutes.post("/vendors", async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    name?: string;
    category?: string;
    mobile?: string;
    gstin?: string;
    photoKey?: string | null;
  }>();

  if (!body.name?.trim()) {
    return c.json({ error: "BAD_REQUEST", message: "Vendor name is required" }, 400);
  }

  const photoKey =
    body.photoKey && body.photoKey.startsWith(`societies/${auth.societyId}/`)
      ? body.photoKey
      : null;

  const db = drizzle(c.env.DB);
  const id = newId();
  await db.insert(vendors).values({
    id,
    societyId: auth.societyId,
    name: body.name.trim(),
    category: body.category?.trim() || "maintenance",
    mobile: body.mobile?.trim() || null,
    gstin: body.gstin?.trim() || null,
    photoKey,
    createdAt: nowIso(),
  });

  const [created] = await db.select().from(vendors).where(eq(vendors.id, id)).limit(1);

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "vendor.create",
    entity: "vendor",
    entityId: id,
    diff: { actorRole: auth.role, name: created.name, category: created.category },
  });

  return c.json({ vendor: created }, 201);
});

/* ---------------- EXPENSES (MAKER-CHECKER) ---------------- */

expenseRoutes.get("/", async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const { page, limit, offset } = parsePagination(c, 25, 200, 200);
  const status = c.req.query("status")?.trim();

  const conditions: SQL[] = [eq(expenses.societyId, auth.societyId)];
  if (status && status !== "all") {
    conditions.push(eq(expenses.status, status));
  }
  const whereClause = and(...conditions);

  const [[countRow], [summaryRow], rows] = await Promise.all([
    db.select({ total: count() }).from(expenses).where(whereClause),
    db
      .select({
        pendingCount: sql<number>`COALESCE(SUM(CASE WHEN ${expenses.status} = 'proposed' THEN 1 ELSE 0 END), 0)`,
        approvedTotalPaise: sql<number>`COALESCE(SUM(CASE WHEN ${expenses.status} IN ('approved', 'paid') THEN ${expenses.amountPaise} ELSE 0 END), 0)`,
        paidTotalPaise: sql<number>`COALESCE(SUM(CASE WHEN ${expenses.status} = 'paid' THEN ${expenses.amountPaise} ELSE 0 END), 0)`,
      })
      .from(expenses)
      .where(eq(expenses.societyId, auth.societyId)),
    db
      .select({
        id: expenses.id,
        vendorId: expenses.vendorId,
        vendorName: vendors.name,
        category: expenses.category,
        title: expenses.title,
        amountPaise: expenses.amountPaise,
        expenseDate: expenses.expenseDate,
        paymentMode: expenses.paymentMode,
        status: expenses.status,
        note: expenses.note,
        receiptKey: expenses.receiptKey,
        proposedBy: expenses.proposedBy,
        approvedBy: expenses.approvedBy,
        approvedAt: expenses.approvedAt,
        createdAt: expenses.createdAt,
      })
      .from(expenses)
      .leftJoin(vendors, eq(expenses.vendorId, vendors.id))
      .where(whereClause)
      .orderBy(desc(expenses.expenseDate), desc(expenses.createdAt))
      .limit(limit)
      .offset(offset),
  ]);

  const userIds = Array.from(
    new Set(rows.flatMap((r) => [r.proposedBy, r.approvedBy]).filter(Boolean) as string[]),
  );
  const userRows =
    userIds.length > 0
      ? await db
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(inArray(users.id, userIds))
      : [];
  const userMap = new Map(userRows.map((u) => [u.id, u.name]));

  return c.json({
    expenses: rows.map((r) => ({
      ...r,
      proposedByName: userMap.get(r.proposedBy) || "Committee",
      approvedByName: r.approvedBy ? userMap.get(r.approvedBy) || "Approver" : null,
    })),
    summary: {
      pendingCount: Number(summaryRow?.pendingCount ?? 0),
      approvedTotalPaise: Number(summaryRow?.approvedTotalPaise ?? 0),
      paidTotalPaise: Number(summaryRow?.paidTotalPaise ?? 0),
    },
    pagination: buildPaginationMeta(page, limit, Number(countRow?.total ?? 0)),
  });
});

expenseRoutes.post("/", async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    title?: string;
    category?: string;
    vendorId?: string | null;
    amountPaise?: number;
    expenseDate?: string;
    paymentMode?: "bank" | "cash";
    note?: string;
    receiptKey?: string | null;
  }>();

  const amountPaise = Math.round(Number(body.amountPaise ?? 0));
  if (!body.title?.trim() || amountPaise <= 0) {
    return c.json(
      { error: "BAD_REQUEST", message: "title and positive amountPaise are required" },
      400,
    );
  }

  const receiptKey =
    body.receiptKey && body.receiptKey.startsWith(`societies/${auth.societyId}/`)
      ? body.receiptKey
      : null;

  const db = drizzle(c.env.DB);
  if (body.vendorId) {
    const [validVendor] = await db
      .select({ id: vendors.id })
      .from(vendors)
      .where(and(eq(vendors.id, body.vendorId), eq(vendors.societyId, auth.societyId)))
      .limit(1);
    if (!validVendor) {
      return c.json({ error: "NOT_FOUND", message: "Vendor not found in this society" }, 404);
    }
  }
  const expenseDate = body.expenseDate || new Date().toISOString().slice(0, 10);
  if (await isPeriodClosed(db, auth.societyId, expenseDate.slice(0, 7))) {
    return c.json(
      { error: "MONTH_CLOSED", message: `Month ${expenseDate.slice(0, 7)} is closed. Book an adjustment in an open month.` },
      409,
    );
  }
  const paymentMode = body.paymentMode === "cash" ? "cash" : "bank";
  const id = newId();
  await db.insert(expenses).values({
    id,
    societyId: auth.societyId,
    vendorId: body.vendorId || null,
    category: body.category?.trim() || "maintenance",
    title: body.title.trim(),
    amountPaise,
    expenseDate,
    paymentMode,
    status: "proposed",
    note: body.note?.trim() || null,
    receiptKey,
    proposedBy: auth.sub,
    createdAt: nowIso(),
  });

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "expense.propose",
    entity: "expense",
    entityId: id,
    diff: { title: body.title.trim(), amountPaise, category: body.category || "maintenance" },
  });

  const [created] = await db.select().from(expenses).where(eq(expenses.id, id)).limit(1);
  return c.json({ expense: created }, 201);
});

expenseRoutes.post(
  "/:id/review",
  requireRole("chairman", "secretary", "treasurer"),
  async (c) => {
    const auth = c.get("auth");
    const id = c.req.param("id");
    const body = await c.req.json<{ action?: "approve" | "reject" | "mark_paid"; note?: string }>();

    const db = drizzle(c.env.DB);
    const [expense] = await db
      .select()
      .from(expenses)
      .where(and(eq(expenses.societyId, auth.societyId), eq(expenses.id, id)))
      .limit(1);

    if (!expense) {
      return c.json({ error: "NOT_FOUND", message: "Expense not found" }, 404);
    }
    if (await isPeriodClosed(db, auth.societyId, expense.expenseDate.slice(0, 7))) {
      return c.json(
        { error: "MONTH_CLOSED", message: `Month ${expense.expenseDate.slice(0, 7)} is closed and locked.` },
        409,
      );
    }

    if (body.action === "mark_paid") {
      if (expense.status !== "approved") {
        return c.json({ error: "CONFLICT", message: "Only approved expenses can be marked paid" }, 409);
      }
      await db.update(expenses).set({ status: "paid", paidAt: nowIso() }).where(eq(expenses.id, id));
      await writeAuditLog(db, {
        societyId: auth.societyId,
        userId: auth.sub,
        action: "expense.paid",
        entity: "expense",
        entityId: id,
        diff: { title: expense.title, amountPaise: expense.amountPaise },
      });
      return c.json({ ok: true, status: "paid" });
    }

    if (body.action !== "approve" && body.action !== "reject") {
      return c.json({ error: "BAD_REQUEST", message: "action must be approve, reject, or mark_paid" }, 400);
    }

    if (expense.status !== "proposed") {
      return c.json({ error: "CONFLICT", message: "Expense already reviewed" }, 409);
    }

    // Maker-Checker rule: proposer cannot approve/reject their own expense
    if (expense.proposedBy === auth.sub) {
      return c.json(
        {
          error: "FORBIDDEN",
          message: "Maker-checker rule: you cannot approve or reject your own proposed expense",
        },
        403,
      );
    }

    const nextStatus = body.action === "approve" ? "approved" : "rejected";
    await db
      .update(expenses)
      .set({
        status: nextStatus,
        approvedBy: auth.sub,
        approvedAt: nowIso(),
        note: body.note?.trim() || expense.note,
      })
      .where(eq(expenses.id, id));

    await writeAuditLog(db, {
      societyId: auth.societyId,
      userId: auth.sub,
      action: body.action === "approve" ? "expense.approve" : "expense.reject",
      entity: "expense",
      entityId: id,
      diff: { title: expense.title, amountPaise: expense.amountPaise, note: body.note?.trim() || null },
    });

    return c.json({ ok: true, status: nextStatus });
  },
);

expenseRoutes.delete("/:id", async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const db = drizzle(c.env.DB);

  const [expense] = await db
    .select()
    .from(expenses)
    .where(and(eq(expenses.societyId, auth.societyId), eq(expenses.id, id)))
    .limit(1);

  if (!expense) {
    return c.json({ error: "NOT_FOUND", message: "Expense not found" }, 404);
  }
  if (await isPeriodClosed(db, auth.societyId, expense.expenseDate.slice(0, 7))) {
    return c.json(
      { error: "MONTH_CLOSED", message: `Month ${expense.expenseDate.slice(0, 7)} is closed and locked.` },
      409,
    );
  }
  if (expense.status !== "proposed") {
    return c.json({ error: "CONFLICT", message: "Only proposed expenses can be cancelled" }, 409);
  }
  if (expense.proposedBy !== auth.sub && auth.role !== "chairman") {
    return c.json({ error: "FORBIDDEN", message: "Only the proposer or chairman can cancel this proposal" }, 403);
  }

  await db.delete(expenses).where(eq(expenses.id, id));
  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "expense.cancel",
    entity: "expense",
    entityId: id,
    diff: { title: expense.title, amountPaise: expense.amountPaise },
  });
  return c.json({ ok: true });
});

/* ---------------- COMMITTEE FULL SOCIETY EXPORT PACK ---------------- */

expenseRoutes.get("/export-pack", requireRole("chairman"), async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);

  const [society] = await db
    .select()
    .from(societies)
    .where(eq(societies.id, auth.societyId))
    .limit(1);

  const [socFlats, socMembers, socBills, socPayments, socExpenses, socVendors, socNotices, socComplaints] =
    await Promise.all([
      db.select().from(flats).where(eq(flats.societyId, auth.societyId)),
      db.select().from(societyMembers).where(eq(societyMembers.societyId, auth.societyId)),
      db.select().from(bills).where(eq(bills.societyId, auth.societyId)),
      db.select().from(payments).where(eq(payments.societyId, auth.societyId)),
      db.select().from(expenses).where(eq(expenses.societyId, auth.societyId)),
      db.select().from(vendors).where(eq(vendors.societyId, auth.societyId)),
      db.select().from(notices).where(eq(notices.societyId, auth.societyId)),
      db.select().from(complaints).where(eq(complaints.societyId, auth.societyId)),
    ]);

  return c.json({
    exportedAt: nowIso(),
    society,
    flats: socFlats,
    members: socMembers,
    bills: socBills,
    payments: socPayments,
    expenses: socExpenses,
    vendors: socVendors,
    notices: socNotices,
    complaints: socComplaints,
  });
});
