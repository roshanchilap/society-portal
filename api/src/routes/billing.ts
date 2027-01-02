import { and, count, desc, eq, inArray, isNull, like, lt, or, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import {
  auditLog,
  bankImports,
  bankTransactions,
  billingAdjustments,
  bills,
  billItems,
  chargeHeads,
  expenses,
  flats,
  monthClosings,
  payerMappings,
  paymentAllocations,
  payments,
  slipCounters,
  societies,
  societyMembers,
  users,
} from "../db/schema";
import { writeAuditLog } from "../lib/audit";
import {
  applyOverduePenaltiesForSociety,
  generateBillsForSociety,
  getIstToday,
  getLastDayOfMonth,
  isPeriodClosed,
  parseBankDetails,
  parseSocietySettings,
  verifyAndAllocatePayment,
} from "../lib/billing";
import { newId, nowIso } from "../lib/ids";
import { buildPaginationMeta, parsePagination } from "../lib/pagination";
import { sendPushToCommittee, sendPushToSociety, sendPushToUsers } from "../lib/webpush";
import { requireAuth, requireRole } from "../middleware/auth";
import { COMMITTEE_ROLES, type AppVariables, type Env } from "../types";

export const billingRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

billingRoutes.use("*", requireAuth);

billingRoutes.get("/settings", requireRole(...COMMITTEE_ROLES), async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const [society] = await db
    .select({ settingsJson: societies.settingsJson })
    .from(societies)
    .where(eq(societies.id, auth.societyId))
    .limit(1);

  return c.json({ settings: parseSocietySettings(society?.settingsJson) });
});

billingRoutes.put("/settings", requireRole("chairman", "treasurer", "secretary"), async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    penaltyMode?: "none" | "fixed_monthly" | "percent_monthly";
    lateFeePaise?: number;
    interestPercent?: number;
    dueMode?: "end_of_month" | "fixed_day";
    graceDays?: number;
    autoBillingEnabled?: boolean;
  }>();

  const db = drizzle(c.env.DB);
  const [society] = await db
    .select({ settingsJson: societies.settingsJson })
    .from(societies)
    .where(eq(societies.id, auth.societyId))
    .limit(1);

  const current = parseSocietySettings(society?.settingsJson);
  const updated = {
    penaltyMode: body.penaltyMode ?? current.penaltyMode,
    lateFeePaise:
      body.lateFeePaise !== undefined
        ? Math.max(0, Math.round(Number(body.lateFeePaise)))
        : current.lateFeePaise,
    interestPercent:
      body.interestPercent !== undefined
        ? Math.max(0, Number(body.interestPercent))
        : current.interestPercent,
    dueMode: body.dueMode ?? current.dueMode,
    graceDays:
      body.graceDays !== undefined
        ? Math.min(28, Math.max(1, Math.round(Number(body.graceDays))))
        : current.graceDays,
    autoBillingEnabled:
      auth.role !== "secretary" && body.autoBillingEnabled !== undefined
        ? Boolean(body.autoBillingEnabled)
        : current.autoBillingEnabled,
  };

  const existingBankDetails = parseBankDetails(society?.settingsJson);
  const updatedWithBank = {
    ...updated,
    ...(existingBankDetails ? { bankDetails: existingBankDetails } : {}),
  };

  await db
    .update(societies)
    .set({ settingsJson: JSON.stringify(updatedWithBank) })
    .where(eq(societies.id, auth.societyId));

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "billing.settings_update",
    entity: "society",
    entityId: auth.societyId,
    diff: updated,
  });

  return c.json({ settings: updated });
});

billingRoutes.post("/bills/:id/adjust", requireRole("chairman", "treasurer"), async (c) => {
  const auth = c.get("auth");
  const billId = c.req.param("id");
  const body = await c.req.json<{
    penaltyDeltaPaise?: number;
    reason?: string;
    reAddAfterWaive?: boolean;
  }>();
  const delta = Math.round(Number(body.penaltyDeltaPaise ?? 0));

  if (!delta) {
    return c.json({ error: "BAD_REQUEST", message: "Non-zero penaltyDeltaPaise required" }, 400);
  }
  const reason = body.reason?.trim() || "";
  if ((delta < 0 || body.reAddAfterWaive) && !reason) {
    return c.json(
      {
        error: "BAD_REQUEST",
        message: "Reason is required when waiving or re-adding a penalty",
      },
      400,
    );
  }

  const db = drizzle(c.env.DB);
  const [bill] = await db
    .select()
    .from(bills)
    .where(and(eq(bills.societyId, auth.societyId), eq(bills.id, billId)))
    .limit(1);

  if (!bill) {
    return c.json({ error: "NOT_FOUND", message: "Bill not found" }, 404);
  }
  if (await isPeriodClosed(db, auth.societyId, bill.period)) {
    return c.json(
      { error: "MONTH_CLOSED", message: `Month ${bill.period} is closed. Book an adjustment in an open month.` },
      409,
    );
  }
  if (bill.status === "paid" || bill.status === "rolled_over") {
    return c.json({ error: "CONFLICT", message: "Cannot adjust a settled or rolled-over bill" }, 409);
  }
  if (delta < 0 && -delta > bill.interestPaise) {
    return c.json(
      {
        error: "BAD_REQUEST",
        message: `Waive amount exceeds current penalty of ${bill.interestPaise} paise`,
      },
      400,
    );
  }
  if (
    delta > 0 &&
    !body.reAddAfterWaive &&
    (bill.interestPaise > 0 || bill.penaltyAppliedAt)
  ) {
    return c.json(
      {
        error: "CONFLICT",
        message:
          bill.interestPaise > 0
            ? "Penalty already applied for this flat and month. Waive existing penalty first, or pass reAddAfterWaive: true with a reason to top up."
            : "Penalty was previously waived for this bill. Pass reAddAfterWaive: true with a reason to re-add manually.",
      },
      409,
    );
  }

  const oldBalance = Math.max(0, bill.totalPaise + bill.arrearsPaise + bill.interestPaise - bill.paidPaise);
  const newInterest = Math.max(0, bill.interestPaise + delta);
  const dueTotal = bill.totalPaise + bill.arrearsPaise + newInterest;
  const newBalance = Math.max(0, dueTotal - bill.paidPaise);
  const newStatus = bill.paidPaise >= dueTotal ? "paid" : bill.paidPaise > 0 ? "part_paid" : "issued";
  const nextPenaltyAppliedAt = delta > 0 ? nowIso() : bill.penaltyAppliedAt;

  if (delta > 0) {
    const [penClaimed] = await db
      .update(bills)
      .set({ interestPaise: newInterest, status: newStatus, penaltyAppliedAt: nextPenaltyAppliedAt })
      .where(
        and(
          eq(bills.id, bill.id),
          ...(body.reAddAfterWaive ? [] : [isNull(bills.penaltyAppliedAt)]),
          // Pin the exact interest read above: concurrent add/waive/payment-settle
          // changes it and this claim loses instead of stacking.
          eq(bills.interestPaise, bill.interestPaise),
          sql`${bills.status} NOT IN ('paid', 'rolled_over')`,
        ),
      )
      .returning({ id: bills.id });
    if (!penClaimed) {
      return c.json(
        { error: "CONFLICT", message: "Penalty already applied, or bill is settled/rolled over." },
        409,
      );
    }
    await db.insert(billItems).values({
      id: newId(),
      societyId: auth.societyId,
      billId: bill.id,
      chargeHeadId: null,
      description: body.reAddAfterWaive
        ? `Manual Late Penalty (Re-added: ${reason})`
        : reason || "Manual Late Penalty",
      amountPaise: delta,
    });
  } else {
    const guard = db
      .select({ ok: sql<number>`CASE WHEN changes() = 0 THEN json(char(33)) ELSE 1 END` })
      .from(societies)
      .where(eq(societies.id, auth.societyId)) as unknown as BatchItem<"sqlite">;
    try {
      await db.batch([
        db
          .update(bills)
          .set({ interestPaise: newInterest, status: newStatus, penaltyAppliedAt: nextPenaltyAppliedAt })
          .where(
            and(
              eq(bills.id, bill.id),
              eq(bills.interestPaise, bill.interestPaise),
              sql`${bills.interestPaise} > 0`,
              sql`${bills.status} NOT IN ('paid', 'rolled_over')`,
            ),
          ),
        guard,
        db.insert(billItems).values({
          id: newId(),
          societyId: auth.societyId,
          billId: bill.id,
          chargeHeadId: null,
          description: `Penalty Waived · Fixed Reason - ${reason}`,
          amountPaise: delta,
        }),
      ]);
    } catch (err) {
      if ((err as Error).message.includes("malformed JSON")) {
        return c.json(
          { error: "CONFLICT", message: "Penalty changed or already waived. Please refresh and try again." },
          409,
        );
      }
      throw err;
    }
  }

  const [flat] = await db
    .select({ flatNo: flats.flatNo })
    .from(flats)
    .where(eq(flats.id, bill.flatId))
    .limit(1);

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: delta > 0 ? "billing.penalty_add" : "billing.penalty_waive",
    entity: "bill",
    entityId: bill.id,
    diff: {
      actorRole: auth.role,
      flatNo: flat?.flatNo ?? null,
      period: bill.period,
      amountPaise: Math.abs(delta),
      oldBalancePaise: oldBalance,
      newBalancePaise: newBalance,
      reason: reason || null,
    },
  });

  return c.json({ ok: true, interestPaise: newInterest, status: newStatus });
});

billingRoutes.get("/charge-heads", async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const includeInactive = c.req.query("all") === "1" && COMMITTEE_ROLES.includes(auth.role);
  const condition = includeInactive
    ? eq(chargeHeads.societyId, auth.societyId)
    : and(eq(chargeHeads.societyId, auth.societyId), eq(chargeHeads.active, true));
  const rows = await db
    .select()
    .from(chargeHeads)
    .where(condition)
    .orderBy(chargeHeads.sortOrder, chargeHeads.name);
  return c.json({ chargeHeads: rows });
});

billingRoutes.patch("/charge-heads/:id", requireRole("chairman", "treasurer"), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<{
    active?: boolean;
    defaultAmountPaise?: number;
    basis?: "equal" | "per_sqft" | "fixed";
    name?: string;
  }>();

  const db = drizzle(c.env.DB);
  const [existing] = await db
    .select()
    .from(chargeHeads)
    .where(and(eq(chargeHeads.societyId, auth.societyId), eq(chargeHeads.id, id)))
    .limit(1);

  if (!existing) {
    return c.json({ error: "NOT_FOUND", message: "Charge head not found" }, 404);
  }

  const nextName = body.name?.trim() || existing.name;
  await db
    .update(chargeHeads)
    .set({
      name: nextName,
      basis: body.basis ?? existing.basis,
      defaultAmountPaise:
        body.defaultAmountPaise !== undefined
          ? Math.max(0, Math.round(Number(body.defaultAmountPaise)))
          : existing.defaultAmountPaise,
      active: body.active !== undefined ? body.active : existing.active,
    })
    .where(and(eq(chargeHeads.societyId, auth.societyId), eq(chargeHeads.id, id)));

  if (nextName !== existing.name) {
    await db
      .update(billItems)
      .set({ description: nextName })
      .where(and(eq(billItems.societyId, auth.societyId), eq(billItems.chargeHeadId, id)));
  }

  const [updated] = await db.select().from(chargeHeads).where(eq(chargeHeads.id, id)).limit(1);

  const action =
    body.active !== undefined && body.active !== existing.active
      ? body.active
        ? "billing.charge_head_enable"
        : "billing.charge_head_disable"
      : "billing.charge_head_update";

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action,
    entity: "charge_head",
    entityId: id,
    diff: {
      actorRole: auth.role,
      name: updated.name,
      basis: updated.basis,
      amountPaise: updated.defaultAmountPaise,
      active: updated.active,
      oldActive: existing.active,
    },
  });

  return c.json({ chargeHead: updated });
});

billingRoutes.post("/charge-heads", requireRole("chairman", "treasurer"), async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    name?: string;
    basis?: "equal" | "per_sqft" | "fixed";
    defaultAmountPaise?: number;
    fund?: string;
  }>();

  if (!body.name?.trim()) {
    return c.json({ error: "BAD_REQUEST", message: "name is required" }, 400);
  }

  const db = drizzle(c.env.DB);
  const id = newId();
  await db.insert(chargeHeads).values({
    id,
    societyId: auth.societyId,
    name: body.name.trim(),
    basis: body.basis ?? "equal",
    defaultAmountPaise: Math.max(0, Math.round(Number(body.defaultAmountPaise ?? 0))),
    fund: body.fund ?? "general",
    active: true,
    sortOrder: 0,
  });

  const [created] = await db.select().from(chargeHeads).where(eq(chargeHeads.id, id)).limit(1);

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "billing.charge_head_create",
    entity: "charge_head",
    entityId: id,
    diff: {
      actorRole: auth.role,
      name: created.name,
      basis: created.basis,
      amountPaise: created.defaultAmountPaise,
    },
  });

  return c.json({ chargeHead: created }, 201);
});

async function checkPreviousMonthClosed(
  db: ReturnType<typeof drizzle>,
  societyId: string,
  period: string,
  role: string,
  overrideReason?: string,
) {
  const [py, pm] = period.split("-").map(Number);
  const prevD = new Date(Date.UTC(py, pm - 2, 1));
  const prevPeriod = `${prevD.getUTCFullYear()}-${String(prevD.getUTCMonth() + 1).padStart(2, "0")}`;

  const [priorBill, priorClose] = await Promise.all([
    db
      .select({ id: bills.id })
      .from(bills)
      .where(and(eq(bills.societyId, societyId), lt(bills.period, period)))
      .limit(1),
    db
      .select({ id: monthClosings.id })
      .from(monthClosings)
      .where(
        and(
          eq(monthClosings.societyId, societyId),
          lt(monthClosings.period, period),
          eq(monthClosings.status, "approved"),
        ),
      )
      .limit(1),
  ]);

  // First-ever period for this society is always allowed
  if (priorBill.length === 0 && priorClose.length === 0) {
    return { ok: true as const, overridden: false as const, prevPeriod };
  }

  const [prevApproved] = await db
    .select({ id: monthClosings.id })
    .from(monthClosings)
    .where(
      and(
        eq(monthClosings.societyId, societyId),
        eq(monthClosings.period, prevPeriod),
        eq(monthClosings.status, "approved"),
      ),
    )
    .limit(1);

  if (prevApproved) {
    return { ok: true as const, overridden: false as const, prevPeriod };
  }

  const trimmedOverride = overrideReason?.trim();
  if (trimmedOverride && role === "chairman") {
    return { ok: true as const, overridden: true as const, prevPeriod, overrideReason: trimmedOverride };
  }

  return { ok: false as const, prevPeriod };
}

billingRoutes.post("/generate", requireRole("chairman", "treasurer"), async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{ period?: string; dueDate?: string; overrideReason?: string }>();
  const period = body.period?.trim();
  if (!period || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    return c.json({ error: "BAD_REQUEST", message: "period must be YYYY-MM (01-12)" }, 400);
  }

  const db = drizzle(c.env.DB);
  if (await isPeriodClosed(db, auth.societyId, period)) {
    return c.json({ error: "MONTH_CLOSED", message: `Month ${period} is closed and locked.` }, 409);
  }

  const prevCheck = await checkPreviousMonthClosed(db, auth.societyId, period, auth.role, body.overrideReason);
  if (!prevCheck.ok) {
    return c.json(
      {
        error: "PREVIOUS_MONTH_OPEN",
        message: `Previous month ${prevCheck.prevPeriod} is not closed yet. Close ${prevCheck.prevPeriod} first (or Chairman can override with a reason).`,
      },
      409,
    );
  }
  if (prevCheck.overridden) {
    await writeAuditLog(db, {
      societyId: auth.societyId,
      userId: auth.sub,
      action: "billing.skipped_month_override",
      entity: "bill",
      entityId: period,
      diff: {
        actorRole: auth.role,
        period,
        skippedPrevPeriod: prevCheck.prevPeriod,
        reason: prevCheck.overrideReason,
      },
    });
  }
  const result = await generateBillsForSociety(
    db,
    auth.societyId,
    period,
    auth.sub,
    body.dueDate,
  );

  if (result.reason === "NO_ACTIVE_CHARGE_HEADS") {
    return c.json(
      { error: "BAD_REQUEST", message: "Configure at least one active charge head first" },
      400,
    );
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "billing.generate",
    entity: "bill",
    entityId: period,
    diff: { period, generatedCount: result.generatedCount },
  });

  if (result.generatedCount > 0) {
    const pushJob = sendPushToSociety(c.env, auth.societyId, {
      title: `New Maintenance Bill — ${period}`,
      body: `${result.generatedCount} flat bill(s) generated. Tap to view & pay.`,
      url: "/billing",
      tag: `bill-${period}`,
    });
    try {
      c.executionCtx.waitUntil(pushJob);
    } catch {
      void pushJob;
    }
  }

  return c.json({ period, generatedCount: result.generatedCount }, 201);
});

billingRoutes.post("/penalties/run", requireRole("chairman", "treasurer"), async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{ asOfDate?: string }>().catch(() => ({ asOfDate: undefined }));
  const today = getIstToday();
  const asOfDate =
    body.asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(body.asOfDate) ? body.asOfDate : today;
  if (asOfDate > today) {
    return c.json({ error: "BAD_REQUEST", message: "asOfDate cannot be in the future" }, 400);
  }
  const db = drizzle(c.env.DB);
  const res = await applyOverduePenaltiesForSociety(db, auth.societyId, asOfDate, auth.sub, auth.role);
  return c.json({ ok: true, asOfDate, penalizedCount: res.penalizedCount });
});

billingRoutes.get("/bills", async (c) => {
  const auth = c.get("auth");
  if (auth.role === "tenant") {
    return c.json(
      { error: "FORBIDDEN", message: "Maintenance billing is only accessible to flat owners and committee." },
      403,
    );
  }
  const db = drizzle(c.env.DB);
  const isCommittee = COMMITTEE_ROLES.includes(auth.role);
  const { page, limit, offset } = parsePagination(c, 25, 1000, 1000);

  const period = c.req.query("period")?.trim();
  const status = c.req.query("status")?.trim();
  const flatId = c.req.query("flatId")?.trim();
  const q = c.req.query("q")?.trim();

  const conditions: SQL[] = [eq(bills.societyId, auth.societyId)];
  if (!isCommittee) {
    conditions.push(eq(bills.flatId, auth.flatId ?? "__none__"));
  } else if (flatId) {
    conditions.push(eq(bills.flatId, flatId));
  }
  if (period) conditions.push(eq(bills.period, period));
  if (status) conditions.push(eq(bills.status, status));
  if (q) {
    const pattern = `%${q}%`;
    conditions.push(or(like(flats.flatNo, pattern), like(bills.billNo, pattern))!);
  }

  const whereClause = and(...conditions);

  const [countRow] = await db
    .select({ total: count() })
    .from(bills)
    .innerJoin(flats, eq(bills.flatId, flats.id))
    .where(whereClause);

  const summaryConditions: SQL[] = [
    eq(bills.societyId, auth.societyId),
    sql`${bills.status} != 'cancelled'`,
  ];
  if (!isCommittee) summaryConditions.push(eq(bills.flatId, auth.flatId ?? "__none__"));
  if (period) {
    summaryConditions.push(eq(bills.period, period));
  } else {
    summaryConditions.push(sql`${bills.status} != 'rolled_over'`);
  }

  const [sumRow] = await db
    .select({
      totalBilledPaise: sql<number>`COALESCE(SUM(${bills.totalPaise} + ${bills.arrearsPaise} + ${bills.interestPaise}), 0)`,
      totalCollectedPaise: sql<number>`COALESCE(SUM(${bills.paidPaise}), 0)`,
      totalPendingPaise: sql<number>`COALESCE(SUM(MAX(0, ${bills.totalPaise} + ${bills.arrearsPaise} + ${bills.interestPaise} - ${bills.paidPaise})), 0)`,
      unpaidCount: sql<number>`COALESCE(SUM(CASE WHEN ${bills.status} != 'paid' THEN 1 ELSE 0 END), 0)`,
    })
    .from(bills)
    .where(and(...summaryConditions));

  const rows = await db
    .select({
      id: bills.id,
      flatId: bills.flatId,
      flatNo: flats.flatNo,
      period: bills.period,
      billNo: bills.billNo,
      totalPaise: bills.totalPaise,
      arrearsPaise: bills.arrearsPaise,
      interestPaise: bills.interestPaise,
      paidPaise: bills.paidPaise,
      advanceAppliedPaise: bills.advanceAppliedPaise,
      penaltyAppliedAt: bills.penaltyAppliedAt,
      dueDate: bills.dueDate,
      status: bills.status,
      createdAt: bills.createdAt,
    })
    .from(bills)
    .innerJoin(flats, eq(bills.flatId, flats.id))
    .where(whereClause)
    .orderBy(desc(bills.period), flats.flatNo)
    .limit(limit)
    .offset(offset);

  const periodScopeConditions: SQL[] = [
    eq(bills.societyId, auth.societyId),
    sql`${bills.status} != 'cancelled'`,
  ];
  if (!isCommittee) periodScopeConditions.push(eq(bills.flatId, auth.flatId ?? "__none__"));

  const periodGroupRows = await db
    .select({
      period: bills.period,
      totalBilledPaise: sql<number>`COALESCE(SUM(${bills.totalPaise} + ${bills.arrearsPaise} + ${bills.interestPaise}), 0)`,
      totalCollectedPaise: sql<number>`COALESCE(SUM(${bills.paidPaise}), 0)`,
      totalPendingPaise: sql<number>`COALESCE(SUM(MAX(0, ${bills.totalPaise} + ${bills.arrearsPaise} + ${bills.interestPaise} - ${bills.paidPaise})), 0)`,
    })
    .from(bills)
    .where(and(...periodScopeConditions))
    .groupBy(bills.period);

  const periodSummaries: Record<
    string,
    { totalBilledPaise: number; totalCollectedPaise: number; totalPendingPaise: number }
  > = {};
  for (const pr of periodGroupRows) {
    periodSummaries[pr.period] = {
      totalBilledPaise: Number(pr.totalBilledPaise ?? 0),
      totalCollectedPaise: Number(pr.totalCollectedPaise ?? 0),
      totalPendingPaise: Number(pr.totalPendingPaise ?? 0),
    };
  }

  return c.json({
    bills: rows,
    summary: {
      totalBilledPaise: Number(sumRow?.totalBilledPaise ?? 0),
      totalCollectedPaise: Number(sumRow?.totalCollectedPaise ?? 0),
      totalPendingPaise: Number(sumRow?.totalPendingPaise ?? 0),
      unpaidCount: Number(sumRow?.unpaidCount ?? 0),
    },
    periodSummaries,
    pagination: buildPaginationMeta(page, limit, Number(countRow?.total ?? 0)),
  });
});

billingRoutes.get("/defaulters", requireRole(...COMMITTEE_ROLES), async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);

  const unpaid = await db
    .select({
      billId: bills.id,
      flatId: bills.flatId,
      flatNo: flats.flatNo,
      period: bills.period,
      totalPaise: bills.totalPaise,
      arrearsPaise: bills.arrearsPaise,
      interestPaise: bills.interestPaise,
      paidPaise: bills.paidPaise,
      advanceAppliedPaise: bills.advanceAppliedPaise,
      dueDate: bills.dueDate,
      status: bills.status,
    })
    .from(bills)
    .innerJoin(flats, eq(bills.flatId, flats.id))
    .where(
      and(
        eq(bills.societyId, auth.societyId),
        sql`${bills.status} IN ('issued', 'part_paid', 'overdue')`,
      ),
    )
    .orderBy(flats.flatNo, desc(bills.period));

  const byFlat = new Map<
    string,
    {
      flatId: string;
      flatNo: string;
      unpaidBillsCount: number;
      totalDuePaise: number;
      oldestDueDate: string;
      periods: string[];
    }
  >();

  for (const row of unpaid) {
    const due = Math.max(
      0,
      row.totalPaise + row.arrearsPaise + row.interestPaise - row.paidPaise,
    );
    if (due === 0) continue;

    const existing = byFlat.get(row.flatId);
    if (!existing) {
      byFlat.set(row.flatId, {
        flatId: row.flatId,
        flatNo: row.flatNo,
        unpaidBillsCount: 1,
        totalDuePaise: due,
        oldestDueDate: row.dueDate,
        periods: [row.period],
      });
    } else {
      existing.unpaidBillsCount += 1;
      existing.totalDuePaise += due;
      if (row.dueDate < existing.oldestDueDate) existing.oldestDueDate = row.dueDate;
      existing.periods.push(row.period);
    }
  }

  return c.json({ defaulters: Array.from(byFlat.values()) });
});

billingRoutes.get("/payments", async (c) => {
  const auth = c.get("auth");
  if (auth.role === "tenant") {
    return c.json(
      { error: "FORBIDDEN", message: "Maintenance payments are only accessible to flat owners and committee." },
      403,
    );
  }
  const db = drizzle(c.env.DB);
  const isCommittee = COMMITTEE_ROLES.includes(auth.role);
  const { page, limit, offset } = parsePagination(c, 25, 1000, 1000);

  const status = c.req.query("status")?.trim();
  const flatId = c.req.query("flatId")?.trim();
  const q = c.req.query("q")?.trim();

  const conditions: SQL[] = [eq(payments.societyId, auth.societyId)];
  if (!isCommittee) {
    conditions.push(eq(payments.flatId, auth.flatId ?? "__none__"));
  } else if (flatId) {
    conditions.push(eq(payments.flatId, flatId));
  }
  if (status) conditions.push(eq(payments.status, status));
  if (q) {
    const pattern = `%${q}%`;
    conditions.push(
      or(like(flats.flatNo, pattern), like(payments.utr, pattern), like(payments.receiptNo, pattern))!,
    );
  }

  const whereClause = and(...conditions);

  const [countRow] = await db
    .select({ total: count() })
    .from(payments)
    .innerJoin(flats, eq(payments.flatId, flats.id))
    .where(whereClause);

  const rows = await db
    .select({
      id: payments.id,
      flatId: payments.flatId,
      flatNo: flats.flatNo,
      billId: payments.billId,
      amountPaise: payments.amountPaise,
      method: payments.method,
      utr: payments.utr,
      proofKey: payments.proofKey,
      status: payments.status,
      receiptNo: payments.receiptNo,
      note: payments.note,
      createdAt: payments.createdAt,
    })
    .from(payments)
    .innerJoin(flats, eq(payments.flatId, flats.id))
    .where(whereClause)
    .orderBy(desc(payments.createdAt))
    .limit(limit)
    .offset(offset);

  return c.json({
    payments: rows,
    pagination: buildPaginationMeta(page, limit, Number(countRow?.total ?? 0)),
  });
});

billingRoutes.post("/payments", async (c) => {
  const auth = c.get("auth");
  if (auth.role === "tenant") {
    return c.json(
      { error: "FORBIDDEN", message: "Only flat owners or committee can submit maintenance payments." },
      403,
    );
  }
  const body = await c.req.json<{
    flatId?: string;
    billId?: string;
    amountPaise?: number;
    method?: "upi" | "cash" | "cheque" | "bank";
    utr?: string;
    proofKey?: string | null;
    note?: string;
  }>();

  const isCommittee = COMMITTEE_ROLES.includes(auth.role);
  const targetFlatId = isCommittee ? (body.flatId ?? auth.flatId) : auth.flatId;
  const amountPaise = Math.round(Number(body.amountPaise ?? 0));

  if (!targetFlatId || amountPaise <= 0) {
    return c.json({ error: "BAD_REQUEST", message: "Valid flat and positive amountPaise required" }, 400);
  }

  const db = drizzle(c.env.DB);
  const [validFlat] = await db
    .select({ id: flats.id })
    .from(flats)
    .where(and(eq(flats.id, targetFlatId), eq(flats.societyId, auth.societyId), isNull(flats.deletedAt)))
    .limit(1);
  if (!validFlat) {
    return c.json({ error: "NOT_FOUND", message: "Flat not found in this society" }, 404);
  }

  let targetPeriod = getIstToday().slice(0, 7);
  if (body.billId) {
    const [targetBill] = await db
      .select({ period: bills.period, flatId: bills.flatId })
      .from(bills)
      .where(and(eq(bills.societyId, auth.societyId), eq(bills.id, body.billId)))
      .limit(1);
    if (!targetBill || targetBill.flatId !== targetFlatId) {
      return c.json({ error: "NOT_FOUND", message: "Bill not found for this flat" }, 404);
    }
    targetPeriod = targetBill.period;
  }
  if (await isPeriodClosed(db, auth.societyId, targetPeriod)) {
    return c.json(
      {
        error: "MONTH_CLOSED",
        message: `Month ${targetPeriod} is closed and locked. Payment submissions are not allowed for closed months.`,
      },
      409,
    );
  }

  const method = body.method ?? "upi";
  const utr = body.utr?.trim() || null;

  if (utr) {
    if (method === "upi" && !/^\d{12}$/.test(utr)) {
      return c.json(
        { error: "BAD_REQUEST", message: "UPI UTR must be a 12-digit numeric reference number." },
        400,
      );
    }
    if (method !== "upi" && !/^[A-Za-z0-9-]{4,24}$/.test(utr)) {
      return c.json(
        { error: "BAD_REQUEST", message: "Reference number must be 4–24 alphanumeric characters." },
        400,
      );
    }
  }

  if (utr) {
    const [dup] = await db
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(
          eq(payments.societyId, auth.societyId),
          sql`lower(${payments.utr}) = ${utr.toLowerCase()}`,
          sql`${payments.status} != 'rejected'`,
        ),
      )
      .limit(1);
    if (dup) {
      return c.json(
        {
          error: "CONFLICT",
          message: "Duplicate UTR: this reference has already been submitted or verified.",
        },
        409,
      );
    }
  }

  let proofKey: string | null = null;
  if (body.proofKey !== undefined && body.proofKey !== null && body.proofKey !== "") {
    const rawKey = String(body.proofKey).trim();
    if (!rawKey.startsWith(`societies/${auth.societyId}/payments/`) || rawKey.includes("..")) {
      return c.json({ error: "BAD_REQUEST", message: "Invalid payment proof key" }, 400);
    }
    if (!c.env.BUCKET) {
      return c.json(
        { error: "CONFIG_ERROR", message: "Payment proof verification is unavailable right now. Please try again later." },
        503,
      );
    }
    const head = await c.env.BUCKET.head(rawKey);
    if (!head) {
      return c.json({ error: "BAD_REQUEST", message: "Uploaded payment screenshot not found. Please re-upload." }, 400);
    }
    const meta = head.customMetadata || {};
    if (!meta.societyId || meta.societyId !== auth.societyId) {
      return c.json(
        { error: "FORBIDDEN", message: "Payment screenshot ownership could not be verified. Please re-upload." },
        403,
      );
    }
    const uploaderIsCommittee = COMMITTEE_ROLES.includes((meta.uploaderRole || "") as typeof COMMITTEE_ROLES[number]);
    if (!isCommittee && (!meta.flatId || meta.flatId !== targetFlatId)) {
      return c.json({ error: "FORBIDDEN", message: "Payment screenshot belongs to another flat." }, 403);
    }
    if (isCommittee && !uploaderIsCommittee && meta.flatId && meta.flatId !== targetFlatId) {
      return c.json({ error: "FORBIDDEN", message: "Payment screenshot belongs to another flat." }, 403);
    }
    const [reused] = await db
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(
          eq(payments.societyId, auth.societyId),
          eq(payments.proofKey, rawKey),
          sql`${payments.status} != 'rejected'`,
        ),
      )
      .limit(1);
    if (reused) {
      return c.json(
        { error: "CONFLICT", message: "This payment screenshot has already been used for another payment." },
        409,
      );
    }
    proofKey = rawKey;
  }

  if (!utr && !proofKey && !(isCommittee && method === "cash")) {
    return c.json(
      { error: "BAD_REQUEST", message: "Please provide a transaction reference/UTR or upload a payment screenshot." },
      400,
    );
  }

  const id = newId();
  try {
    await db.insert(payments).values({
      id,
      societyId: auth.societyId,
      flatId: targetFlatId,
      billId: body.billId ?? null,
      amountPaise,
      method: body.method ?? "upi",
      utr,
      proofKey,
      status: "submitted",
      submittedBy: auth.sub,
      note: body.note?.trim() || null,
      createdAt: nowIso(),
    });
  } catch (err) {
    const errMsg = (err as Error).message || "";
    if (errMsg.includes("UNIQUE constraint failed")) {
      if (errMsg.includes("proof_key")) {
        return c.json(
          { error: "CONFLICT", message: "This payment screenshot has already been used for another payment." },
          409,
        );
      }
      return c.json(
        {
          error: "CONFLICT",
          message: "Duplicate UTR: this reference has already been submitted or verified.",
        },
        409,
      );
    }
    throw err;
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "payment.submit",
    entity: "payment",
    entityId: id,
    diff: { flatId: targetFlatId, amountPaise, utr },
  });

  const [created] = await db.select().from(payments).where(eq(payments.id, id)).limit(1);
  const pushJob = sendPushToCommittee(
    c.env,
    auth.societyId,
    {
      title: "New Payment Submitted",
      body: `₹${(amountPaise / 100).toLocaleString("en-IN")} awaiting verification.`,
      url: "/billing",
      tag: `pay-sub-${created.id}`,
    },
    auth.sub,
  );
  try {
    c.executionCtx.waitUntil(pushJob);
  } catch {
    void pushJob;
  }
  return c.json({ payment: created }, 201);
});

billingRoutes.post("/payments/:id/verify", requireRole("chairman", "treasurer"), async (c) => {
  const auth = c.get("auth");
  const paymentId = c.req.param("id");
  const body = await c.req.json<{ action?: "verify" | "reject"; note?: string; bankTxnDate?: string }>();

  if (body.action !== "verify" && body.action !== "reject") {
    return c.json({ error: "BAD_REQUEST", message: "action must be verify or reject" }, 400);
  }
  let manualBankTxnDate: string | null = null;
  if (body.bankTxnDate !== undefined && body.bankTxnDate !== null && body.bankTxnDate !== "") {
    const trimmed = String(body.bankTxnDate).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return c.json({ error: "BAD_REQUEST", message: "bankTxnDate must be YYYY-MM-DD" }, 400);
    }
    const [yy, mm, dd] = trimmed.split("-").map(Number);
    const dt = new Date(Date.UTC(yy, mm - 1, dd));
    if (dt.getUTCFullYear() !== yy || dt.getUTCMonth() !== mm - 1 || dt.getUTCDate() !== dd) {
      return c.json({ error: "BAD_REQUEST", message: "bankTxnDate is not a valid calendar date" }, 400);
    }
    manualBankTxnDate = trimmed;
  }

  const db = drizzle(c.env.DB);
  const [payment] = await db
    .select()
    .from(payments)
    .where(and(eq(payments.societyId, auth.societyId), eq(payments.id, paymentId)))
    .limit(1);

  if (!payment) {
    return c.json({ error: "NOT_FOUND", message: "Payment not found" }, 404);
  }
  if (payment.status !== "submitted") {
    return c.json({ error: "CONFLICT", message: "Payment already processed" }, 409);
  }

  const isOwnFlat = Boolean(auth.flatId && payment.flatId === auth.flatId);

  if (body.action === "verify" && isOwnFlat) {
    const otherApprovers = await db
      .select({ id: societyMembers.id })
      .from(societyMembers)
      .where(
        and(
          eq(societyMembers.societyId, auth.societyId),
          sql`${societyMembers.role} IN ('chairman', 'treasurer')`,
          sql`${societyMembers.userId} != ${auth.sub}`,
        ),
      )
      .limit(1);
    if (otherApprovers.length > 0) {
      return c.json(
        {
          error: "FORBIDDEN",
          message: "Self-verification blocked: ask another office bearer to verify your own flat's payment.",
        },
        403,
      );
    }
  }

  const now = nowIso();
  if (body.action === "reject") {
    const guard = db
      .select({ ok: sql<number>`CASE WHEN changes() = 0 THEN json(char(33)) ELSE 1 END` })
      .from(societies)
      .where(eq(societies.id, auth.societyId)) as unknown as BatchItem<"sqlite">;
    // Legacy/inconsistent state: a bank txn already matched to this submitted payment.
    // Reject must unwind it atomically, never leave a matched txn pointing at a
    // rejected payment (rowsMatched and payer learning included).
    const matchedTxns = await db
      .select()
      .from(bankTransactions)
      .where(
        and(
          eq(bankTransactions.societyId, auth.societyId),
          eq(bankTransactions.matchedPaymentId, payment.id),
          eq(bankTransactions.matchStatus, "matched"),
        ),
      );
    const unwindOps: BatchItem<"sqlite">[] = [];
    const matchedByImport = new Map<string, number>();
    for (const txn of matchedTxns) {
      matchedByImport.set(txn.importId, (matchedByImport.get(txn.importId) ?? 0) + 1);
      unwindOps.push(
        db
          .update(bankTransactions)
          .set({
            matchStatus: "unmatched",
            matchConfidence: "none",
            suggestedFlatId: null,
            suggestedPaymentId: null,
            matchedFlatId: null,
            matchedPaymentId: null,
            matchedBy: null,
            matchedAt: null,
            ignoreReason: sql`CASE WHEN ${bankTransactions.ignoreReason} = 'utr_amount_mismatch' THEN NULL ELSE ${bankTransactions.ignoreReason} END`,
          })
          .where(
            and(
              eq(bankTransactions.societyId, auth.societyId),
              eq(bankTransactions.id, txn.id),
              eq(bankTransactions.matchStatus, "matched"),
            ),
          ),
      );
      if (txn.payerKey) {
        const normPayer = txn.payerKey.trim().toLowerCase().slice(0, 120);
        const payerFlatId = txn.matchedFlatId ?? payment.flatId;
        unwindOps.push(
          db
            .delete(payerMappings)
            .where(
              and(
                eq(payerMappings.societyId, auth.societyId),
                eq(payerMappings.payerKey, normPayer),
                eq(payerMappings.flatId, payerFlatId),
                sql`${payerMappings.confirmedCount} <= 1`,
              ),
            ),
          db
            .update(payerMappings)
            .set({ confirmedCount: sql`${payerMappings.confirmedCount} - 1` })
            .where(
              and(
                eq(payerMappings.societyId, auth.societyId),
                eq(payerMappings.payerKey, normPayer),
                eq(payerMappings.flatId, payerFlatId),
                sql`${payerMappings.confirmedCount} > 1`,
              ),
            ),
        );
      }
    }
    for (const [importId, count] of matchedByImport) {
      unwindOps.push(
        db
          .update(bankImports)
          .set({ rowsMatched: sql`max(0, ${bankImports.rowsMatched} - ${count})` })
          .where(and(eq(bankImports.societyId, auth.societyId), eq(bankImports.id, importId))),
      );
    }
    try {
      await db.batch([
        db
          .update(payments)
          .set({
            status: "rejected",
            verifiedBy: auth.sub,
            verifiedAt: now,
            note: body.note ?? payment.note,
          })
          .where(
            and(
              eq(payments.societyId, auth.societyId),
              eq(payments.id, payment.id),
              eq(payments.status, "submitted"),
            ),
          ),
        guard,
        db
          .update(bankTransactions)
          .set({
            matchStatus: sql`CASE WHEN ${bankTransactions.matchStatus} = 'suggested' THEN 'unmatched' ELSE ${bankTransactions.matchStatus} END`,
            matchConfidence: "none",
            suggestedFlatId: null,
            suggestedPaymentId: null,
            ignoreReason: sql`CASE WHEN ${bankTransactions.ignoreReason} = 'utr_amount_mismatch' THEN NULL ELSE ${bankTransactions.ignoreReason} END`,
          })
          .where(
            and(
              eq(bankTransactions.societyId, auth.societyId),
              eq(bankTransactions.suggestedPaymentId, payment.id),
              sql`${bankTransactions.matchStatus} != 'matched'`,
            ),
          ),
        ...unwindOps,
        db.insert(auditLog).values({
          id: newId(),
          societyId: auth.societyId,
          userId: auth.sub,
          action: "payment.reject",
          entity: "payment",
          entityId: payment.id,
          diffJson: JSON.stringify({
            amountPaise: payment.amountPaise,
            note: body.note,
            unwoundBankTxnIds: matchedTxns.map((t) => t.id),
          }),
          createdAt: now,
        }),
      ] as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
    } catch (err) {
      if ((err as Error).message.includes("malformed JSON")) {
        return c.json({ error: "CONFLICT", message: "Payment already processed" }, 409);
      }
      throw err;
    }
    if (payment.submittedBy) {
      const pushJob = sendPushToUsers(c.env, auth.societyId, [payment.submittedBy], {
        title: "Payment Rejected",
        body: body.note
          ? `Your payment of ₹${(payment.amountPaise / 100).toLocaleString("en-IN")} was rejected: ${body.note}`
          : `Your payment of ₹${(payment.amountPaise / 100).toLocaleString("en-IN")} was rejected. Please check UTR.`,
        url: "/billing",
        tag: `pay-rej-${payment.id}`,
      });
      try {
        c.executionCtx.waitUntil(pushJob);
      } catch {
        void pushJob;
      }
    }
    return c.json({ status: "rejected" });
  }

  let checkPeriod = now.slice(0, 7);
  if (payment.billId) {
    const [targetBill] = await db
      .select({ period: bills.period })
      .from(bills)
      .where(and(eq(bills.societyId, auth.societyId), eq(bills.id, payment.billId)))
      .limit(1);
    if (targetBill) checkPeriod = targetBill.period;
  }
  if (await isPeriodClosed(db, auth.societyId, checkPeriod)) {
    return c.json(
      { error: "MONTH_CLOSED", message: `Month ${checkPeriod} is closed. Book a reversal/adjustment in an open month.` },
      409,
    );
  }
  if (manualBankTxnDate && (await isPeriodClosed(db, auth.societyId, manualBankTxnDate.slice(0, 7)))) {
    return c.json(
      {
        error: "MONTH_CLOSED",
        message: `Bank transaction month ${manualBankTxnDate.slice(0, 7)} is closed. Cannot backdate payment into a closed month.`,
      },
      409,
    );
  }

  const [flatInfo] = await db
    .select({ flatNo: flats.flatNo, advancePaise: flats.advancePaise })
    .from(flats)
    .where(eq(flats.id, payment.flatId))
    .limit(1);

  const openBefore = await db
    .select({
      totalPaise: bills.totalPaise,
      arrearsPaise: bills.arrearsPaise,
      interestPaise: bills.interestPaise,
      paidPaise: bills.paidPaise,
    })
    .from(bills)
    .where(
      and(
        eq(bills.societyId, auth.societyId),
        eq(bills.flatId, payment.flatId),
        inArray(bills.status, ["issued", "part_paid", "overdue"]),
      ),
    );
  const oldBalancePaise = openBefore.reduce(
    (s, b) => s + Math.max(0, b.totalPaise + b.arrearsPaise + b.interestPaise - b.paidPaise),
    0,
  );

  const { receiptNo, allocatedPaise, advanceAddedPaise } = await verifyAndAllocatePayment(db, {
    societyId: auth.societyId,
    paymentId: payment.id,
    flatId: payment.flatId,
    amountPaise: payment.amountPaise,
    verifiedBy: auth.sub,
    note: body.note ?? payment.note,
    ...(manualBankTxnDate
      ? {
          paymentMeta: {
            method: payment.method,
            utr: payment.utr,
            bankTxnDate: manualBankTxnDate,
          },
        }
      : {}),
    buildPostOps: ({ receiptNo: rNo, allocatedPaise: allocP, advanceAddedPaise: advP, now: ts }) => [
      db.insert(auditLog).values({
        id: newId(),
        societyId: auth.societyId,
        userId: auth.sub,
        action: "payment.verify",
        entity: "payment",
        entityId: payment.id,
        diffJson: JSON.stringify({
          actorRole: auth.role,
          flatNo: flatInfo?.flatNo ?? null,
          receiptNo: rNo,
          amountPaise: payment.amountPaise,
          allocatedPaise: allocP,
          advanceAddedPaise: advP,
          oldBalancePaise,
          newBalancePaise: Math.max(0, oldBalancePaise - allocP),
          flatId: payment.flatId,
        }),
        createdAt: ts,
      }),
    ],
  });
  if (payment.submittedBy) {
    const pushJob = sendPushToUsers(c.env, auth.societyId, [payment.submittedBy], {
      title: `Payment Verified — ${receiptNo}`,
      body: `₹${(payment.amountPaise / 100).toLocaleString("en-IN")} received. Tap to view your receipt.`,
      url: "/billing",
      tag: `pay-ver-${payment.id}`,
    });
    try {
      c.executionCtx.waitUntil(pushJob);
    } catch {
      void pushJob;
    }
  }
  return c.json({ status: "verified", receiptNo });
});

billingRoutes.post("/payments/:id/reverse", requireRole("chairman", "treasurer"), async (c) => {
  const auth = c.get("auth");
  const paymentId = c.req.param("id");
  const body = await c.req.json<{ reason?: string }>().catch(() => ({ reason: undefined }));
  const reason = body.reason?.trim() || "";
  if (!reason) {
    return c.json({ error: "BAD_REQUEST", message: "Reason is required to reverse a verified payment" }, 400);
  }

  const db = drizzle(c.env.DB);
  const [payment] = await db
    .select()
    .from(payments)
    .where(and(eq(payments.societyId, auth.societyId), eq(payments.id, paymentId)))
    .limit(1);

  if (!payment) {
    return c.json({ error: "NOT_FOUND", message: "Payment not found" }, 404);
  }
  if (payment.status !== "verified") {
    return c.json({ error: "CONFLICT", message: "Only verified payments can be reversed" }, 409);
  }

  const allocs = await db
    .select({
      id: paymentAllocations.id,
      billId: paymentAllocations.billId,
      amountPaise: paymentAllocations.amountPaise,
    })
    .from(paymentAllocations)
    .where(and(eq(paymentAllocations.societyId, auth.societyId), eq(paymentAllocations.paymentId, payment.id)));

  let totalAllocated = 0;
  for (const al of allocs) {
    totalAllocated += al.amountPaise;
    const [b] = await db
      .select()
      .from(bills)
      .where(and(eq(bills.societyId, auth.societyId), eq(bills.id, al.billId)))
      .limit(1);
    if (!b) continue;
    if (await isPeriodClosed(db, auth.societyId, b.period)) {
      return c.json(
        {
          error: "MONTH_CLOSED",
          message: `Month ${b.period} is closed. Book a reversal/adjustment in an open month instead.`,
        },
        409,
      );
    }
  }

  // Maker-checker: verifier cannot reverse their own verification when another Chairman/Treasurer exists
  const otherApprovers = await db
    .select({ id: societyMembers.id })
    .from(societyMembers)
    .where(
      and(
        eq(societyMembers.societyId, auth.societyId),
        sql`${societyMembers.role} IN ('chairman', 'treasurer')`,
        sql`${societyMembers.userId} != ${auth.sub}`,
      ),
    )
    .limit(1);
  if (otherApprovers.length > 0 && payment.verifiedBy === auth.sub) {
    return c.json(
      {
        error: "FORBIDDEN",
        message: "Maker-checker rule: another office bearer must reverse this payment.",
      },
      403,
    );
  }

  if (payment.bankTxnDate && (await isPeriodClosed(db, auth.societyId, payment.bankTxnDate.slice(0, 7)))) {
    return c.json(
      {
        error: "MONTH_CLOSED",
        message: `Bank transaction month ${payment.bankTxnDate.slice(0, 7)} is closed. Book a correction in an open month instead.`,
      },
      409,
    );
  }
  if (allocs.length === 0 && !payment.bankTxnDate) {
    const payPeriod = (payment.verifiedAt || payment.createdAt).slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(payPeriod) && (await isPeriodClosed(db, auth.societyId, payPeriod))) {
      return c.json(
        {
          error: "MONTH_CLOSED",
          message: `Month ${payPeriod} is closed. Book a reversal/adjustment in an open month instead.`,
        },
        409,
      );
    }
  }

  const matchedBankTxns = await db
    .select()
    .from(bankTransactions)
    .where(
      and(
        eq(bankTransactions.societyId, auth.societyId),
        eq(bankTransactions.matchedPaymentId, payment.id),
        eq(bankTransactions.matchStatus, "matched"),
      ),
    );

  const guard = db
    .select({ ok: sql<number>`CASE WHEN changes() = 0 THEN json(char(33)) ELSE 1 END` })
    .from(societies)
    .where(eq(societies.id, auth.societyId)) as unknown as BatchItem<"sqlite">;

  const ops: BatchItem<"sqlite">[] = [
    db
      .update(payments)
      .set({ status: "reversed", note: reason })
      .where(and(eq(payments.id, payment.id), eq(payments.status, "verified"))),
    guard,
  ];

  for (const al of allocs) {
    const [b] = await db
      .select()
      .from(bills)
      .where(eq(bills.id, al.billId))
      .limit(1);
    if (!b) continue;
    const nextPaid = Math.max(0, b.paidPaise - al.amountPaise);
    const dueTotal = b.totalPaise + b.arrearsPaise + b.interestPaise;
    const nextStatus =
      b.status === "rolled_over"
        ? "rolled_over"
        : nextPaid >= dueTotal
          ? "paid"
          : nextPaid > 0
            ? "part_paid"
            : "issued";
    ops.push(
      db
        .update(bills)
        .set({
          paidPaise: sql`max(0, ${bills.paidPaise} - ${al.amountPaise})`,
          status: sql`CASE WHEN ${bills.status} = 'rolled_over' THEN 'rolled_over' WHEN max(0, ${bills.paidPaise} - ${al.amountPaise}) >= ${bills.totalPaise} + ${bills.arrearsPaise} + ${bills.interestPaise} THEN 'paid' WHEN max(0, ${bills.paidPaise} - ${al.amountPaise}) > 0 THEN 'part_paid' ELSE 'issued' END`,
        })
        .where(eq(bills.id, b.id)),
    );
  }

  if (allocs.length > 0) {
    ops.push(db.delete(paymentAllocations).where(eq(paymentAllocations.paymentId, payment.id)));
  }

  const excessAdvance = Math.max(0, payment.amountPaise - totalAllocated);
  const [flat] = await db
    .select({ flatNo: flats.flatNo, advancePaise: flats.advancePaise })
    .from(flats)
    .where(eq(flats.id, payment.flatId))
    .limit(1);

  if (excessAdvance > 0) {
    if (!flat || flat.advancePaise < excessAdvance) {
      return c.json(
        {
          error: "CONFLICT",
          message:
            "Excess advance from this payment has already been applied to a newer bill. Reverse or adjust that bill first.",
        },
        409,
      );
    }
    ops.push(
      db
        .update(flats)
        .set({ advancePaise: sql`${flats.advancePaise} - ${excessAdvance}` })
        .where(and(eq(flats.id, payment.flatId), sql`${flats.advancePaise} >= ${excessAdvance}`)),
      guard,
    );
  }

  for (const matchedBankTxn of matchedBankTxns) {
    ops.push(
      db
        .update(bankTransactions)
        .set({
          matchStatus: "unmatched",
          matchConfidence: "none",
          suggestedFlatId: null,
          suggestedPaymentId: null,
          matchedFlatId: null,
          matchedPaymentId: null,
          matchedBy: null,
          matchedAt: null,
        })
        .where(
          and(
            eq(bankTransactions.societyId, auth.societyId),
            eq(bankTransactions.id, matchedBankTxn.id),
            eq(bankTransactions.matchStatus, "matched"),
          ),
        ),
      db
        .update(bankImports)
        .set({ rowsMatched: sql`max(0, ${bankImports.rowsMatched} - 1)` })
        .where(and(eq(bankImports.societyId, auth.societyId), eq(bankImports.id, matchedBankTxn.importId))),
    );
    if (matchedBankTxn.payerKey) {
      const normPayer = matchedBankTxn.payerKey.trim().toLowerCase().slice(0, 120);
      ops.push(
        db
          .delete(payerMappings)
          .where(
            and(
              eq(payerMappings.societyId, auth.societyId),
              eq(payerMappings.payerKey, normPayer),
              eq(payerMappings.flatId, matchedBankTxn.matchedFlatId ?? payment.flatId),
              sql`${payerMappings.confirmedCount} <= 1`,
            ),
          ),
        db
          .update(payerMappings)
          .set({ confirmedCount: sql`${payerMappings.confirmedCount} - 1` })
          .where(
            and(
              eq(payerMappings.societyId, auth.societyId),
              eq(payerMappings.payerKey, normPayer),
              eq(payerMappings.flatId, matchedBankTxn.matchedFlatId ?? payment.flatId),
              sql`${payerMappings.confirmedCount} > 1`,
            ),
          ),
      );
    }
  }

  ops.push(
    db.insert(auditLog).values({
      id: newId(),
      societyId: auth.societyId,
      userId: auth.sub,
      action: "payment.reverse",
      entity: "payment",
      entityId: payment.id,
      diffJson: JSON.stringify({
        actorRole: auth.role,
        flatNo: flat?.flatNo ?? null,
        receiptNo: payment.receiptNo,
        amountPaise: payment.amountPaise,
        reason,
        ...(matchedBankTxns.length ? { unwoundBankTxnIds: matchedBankTxns.map((t) => t.id) } : {}),
      }),
      createdAt: nowIso(),
    }),
  );

  try {
    await db.batch(ops as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
  } catch (err) {
    if ((err as Error).message.includes("malformed JSON")) {
      return c.json({ error: "CONFLICT", message: "Payment already reversed or advance changed" }, 409);
    }
    throw err;
  }

  return c.json({
    ok: true,
    status: "reversed",
    unwoundBankTxnId: matchedBankTxns[0]?.id ?? null,
    unwoundBankTxnIds: matchedBankTxns.map((t) => t.id),
  });
});

billingRoutes.get("/payments/:id/receipt", async (c) => {
  const auth = c.get("auth");
  if (auth.role === "tenant") {
    return c.json(
      { error: "FORBIDDEN", message: "Receipts are only accessible to flat owners and committee." },
      403,
    );
  }
  const paymentId = c.req.param("id");
  const isCommittee = COMMITTEE_ROLES.includes(auth.role);
  const db = drizzle(c.env.DB);

  const [payment] = await db
    .select({
      id: payments.id,
      flatId: payments.flatId,
      flatNo: flats.flatNo,
      billId: payments.billId,
      amountPaise: payments.amountPaise,
      method: payments.method,
      utr: payments.utr,
      proofKey: payments.proofKey,
      status: payments.status,
      receiptNo: payments.receiptNo,
      receiptSnapshotJson: payments.receiptSnapshotJson,
      verifiedAt: payments.verifiedAt,
      createdAt: payments.createdAt,
      submittedBy: payments.submittedBy,
    })
    .from(payments)
    .innerJoin(flats, eq(payments.flatId, flats.id))
    .where(and(eq(payments.societyId, auth.societyId), eq(payments.id, paymentId)))
    .limit(1);

  if (!payment || (!isCommittee && payment.flatId !== auth.flatId)) {
    return c.json({ error: "NOT_FOUND", message: "Receipt not found" }, 404);
  }

  if (payment.status !== "verified" || !payment.receiptNo) {
    return c.json({ error: "BAD_REQUEST", message: "Receipt is only available for verified payments" }, 400);
  }

  // Return frozen receipt snapshot stored at issue time (reprint never mutates on later payments/renames)
  if (payment.receiptSnapshotJson) {
    try {
      const frozen = JSON.parse(payment.receiptSnapshotJson) as Record<string, unknown>;
      return c.json({ receipt: { ...frozen, frozen: true } });
    } catch {
      // fall through to legacy reconstruction
    }
  }

  const [society] = await db
    .select({
      name: societies.name,
      address: societies.address,
      city: societies.city,
      registrationNo: societies.registrationNo,
    })
    .from(societies)
    .where(eq(societies.id, auth.societyId))
    .limit(1);

  const ownerRows = await db
    .select({ name: users.name, role: societyMembers.role })
    .from(societyMembers)
    .innerJoin(users, eq(societyMembers.userId, users.id))
    .where(
      and(
        eq(societyMembers.societyId, auth.societyId),
        eq(societyMembers.flatId, payment.flatId),
        sql`${societyMembers.role} != 'tenant'`,
      ),
    );
  const owner = ownerRows.find((m) => m.role === "owner") ?? ownerRows[0];

  let period: string | null = null;
  let targetBillId: string | null = payment.billId;
  if (!targetBillId) {
    const [alloc] = await db
      .select({ billId: paymentAllocations.billId })
      .from(paymentAllocations)
      .where(and(eq(paymentAllocations.societyId, auth.societyId), eq(paymentAllocations.paymentId, payment.id)))
      .limit(1);
    targetBillId = alloc?.billId ?? null;
  }

  let items: Array<{ description: string; amountPaise: number }> = [];
  let billTotalPaise = payment.amountPaise;
  let billPaidPaise = payment.amountPaise;
  let advanceAppliedPaise = 0;
  let penaltyPaise = 0;
  let balanceRemainingPaise = 0;

  if (targetBillId) {
    const [bill] = await db
      .select({
        period: bills.period,
        totalPaise: bills.totalPaise,
        arrearsPaise: bills.arrearsPaise,
        interestPaise: bills.interestPaise,
        paidPaise: bills.paidPaise,
        advanceAppliedPaise: bills.advanceAppliedPaise,
      })
      .from(bills)
      .where(and(eq(bills.societyId, auth.societyId), eq(bills.id, targetBillId)))
      .limit(1);
    period = bill?.period ?? null;
    if (bill) {
      billTotalPaise = bill.totalPaise + bill.arrearsPaise + bill.interestPaise;
      billPaidPaise = bill.paidPaise;
      advanceAppliedPaise = bill.advanceAppliedPaise;
      penaltyPaise = bill.interestPaise;
      balanceRemainingPaise = Math.max(0, billTotalPaise - bill.paidPaise);
    }
    items = await db
      .select({
        description: sql<string>`COALESCE(${chargeHeads.name}, ${billItems.description})`,
        amountPaise: billItems.amountPaise,
      })
      .from(billItems)
      .leftJoin(chargeHeads, eq(billItems.chargeHeadId, chargeHeads.id))
      .where(and(eq(billItems.societyId, auth.societyId), eq(billItems.billId, targetBillId)));
  }

  return c.json({
    receipt: {
      receiptNo: payment.receiptNo,
      frozen: false,
      legacy: true,
      amountPaise: payment.amountPaise,
      billTotalPaise,
      billPaidPaise,
      advanceAppliedPaise,
      penaltyPaise,
      balanceRemainingPaise,
      method: payment.method,
      utr: payment.utr,
      date: payment.verifiedAt || payment.createdAt,
      flatNo: payment.flatNo,
      ownerName: owner?.name || "Resident",
      period,
      items,
      society,
    },
  });
});

/* ---------------- MONTH CLOSING & REVERSAL / ADVANCE ADJUSTMENTS ---------------- */

async function buildMonthSnapshot(
  db: ReturnType<typeof drizzle>,
  societyId: string,
  period: string,
) {
  const flatRows = await db
    .select({ id: flats.id, flatNo: flats.flatNo, advancePaise: flats.advancePaise })
    .from(flats)
    .where(and(eq(flats.societyId, societyId), isNull(flats.deletedAt)))
    .orderBy(flats.flatNo);

  const periodBills = await db
    .select()
    .from(bills)
    .where(and(eq(bills.societyId, societyId), eq(bills.period, period)));
  const billByFlat = new Map(periodBills.map((b) => [b.flatId, b]));

  // Check previous approved closing for opening balances
  const [prevClosing] = await db
    .select()
    .from(monthClosings)
    .where(
      and(
        eq(monthClosings.societyId, societyId),
        lt(monthClosings.period, period),
        eq(monthClosings.status, "approved"),
      ),
    )
    .orderBy(desc(monthClosings.period), desc(monthClosings.version))
    .limit(1);

  const prevFlatMap = new Map<string, { closingArrearsPaise: number; closingAdvancePaise: number }>();
  if (prevClosing) {
    const parsed = JSON.parse(prevClosing.flatSnapshotsJson) as Array<{
      flatId: string;
      closingArrearsPaise: number;
      closingAdvancePaise: number;
    }>;
    for (const row of parsed) {
      prevFlatMap.set(row.flatId, row);
    }
  }

  const [py, pm] = period.split("-").map(Number);
  const prevD = new Date(Date.UTC(py, pm - 2, 1));
  const immediatePrevPeriod = `${prevD.getUTCFullYear()}-${String(prevD.getUTCMonth() + 1).padStart(2, "0")}`;

  const periodEndIso = `${getLastDayOfMonth(period)}T23:59:59.999Z`;
  const allVerified = await db
    .select({
      id: payments.id,
      flatId: payments.flatId,
      billId: payments.billId,
      amountPaise: payments.amountPaise,
      method: payments.method,
      bankTxnDate: payments.bankTxnDate,
      verifiedAt: payments.verifiedAt,
      createdAt: payments.createdAt,
    })
    .from(payments)
    .where(and(eq(payments.societyId, societyId), eq(payments.status, "verified")));

  const billPeriodById = new Map<string, string>();
  const linkedBillIds = Array.from(
    new Set(allVerified.map((p) => p.billId).filter((x): x is string => Boolean(x))),
  );
  for (let i = 0; i < linkedBillIds.length; i += 50) {
    const bRows = await db
      .select({ id: bills.id, period: bills.period })
      .from(bills)
      .where(inArray(bills.id, linkedBillIds.slice(i, i + 50)));
    for (const br of bRows) billPeriodById.set(br.id, br.period);
  }

  const verifiedPayments = allVerified.filter((p) => {
    // Bank statement credits are attributed strictly to the bank transaction date period
    if (p.bankTxnDate) return p.bankTxnDate.startsWith(period);
    const linkedPeriod = p.billId ? billPeriodById.get(p.billId) : undefined;
    if (linkedPeriod) return linkedPeriod === period;
    const vAt = p.verifiedAt || p.createdAt;
    if (vAt.startsWith(period)) return true;
    if (prevClosing?.approvedAt && vAt > prevClosing.approvedAt && vAt <= periodEndIso) return true;
    return false;
  });

  const activeFlatIds = new Set(flatRows.map((f) => f.id));
  const collectedByFlat = new Map<string, number>();
  let totalCollectedPaise = 0;
  let bankInflowPaise = 0;
  let cashInflowPaise = 0;

  for (const p of verifiedPayments) {
    if (!activeFlatIds.has(p.flatId)) continue;
    collectedByFlat.set(p.flatId, (collectedByFlat.get(p.flatId) ?? 0) + p.amountPaise);
    totalCollectedPaise += p.amountPaise;
    if (p.method === "cash") cashInflowPaise += p.amountPaise;
    else bankInflowPaise += p.amountPaise;
  }

  const periodExpenses = await db
    .select({ amountPaise: expenses.amountPaise, paymentMode: expenses.paymentMode })
    .from(expenses)
    .where(
      and(
        eq(expenses.societyId, societyId),
        eq(expenses.status, "paid"),
        sql`substr(COALESCE(${expenses.paidAt}, ${expenses.expenseDate}), 1, 7) = ${period}`,
      ),
    );
  const totalExpensesPaise = periodExpenses.reduce((s, e) => s + e.amountPaise, 0);
  const bankExpensesPaise = periodExpenses
    .filter((e) => e.paymentMode !== "cash")
    .reduce((s, e) => s + e.amountPaise, 0);
  const cashExpensesPaise = periodExpenses
    .filter((e) => e.paymentMode === "cash")
    .reduce((s, e) => s + e.amountPaise, 0);

  const periodAdjRows = await db
    .select({
      flatId: billingAdjustments.flatId,
      targetFlatId: billingAdjustments.targetFlatId,
      kind: billingAdjustments.kind,
      amountPaise: billingAdjustments.amountPaise,
      advanceDeltaPaise: billingAdjustments.advanceDeltaPaise,
      paymentMode: billingAdjustments.paymentMode,
      pendingDebitAppliedPeriod: billingAdjustments.pendingDebitAppliedPeriod,
    })
    .from(billingAdjustments)
    .where(
      and(
        eq(billingAdjustments.societyId, societyId),
        eq(billingAdjustments.openPeriod, period),
        eq(billingAdjustments.status, "approved"),
      ),
    );

  const periodOutflows = periodAdjRows.filter(
    (r) => r.kind === "advance_refund" || r.kind === "reversal",
  );
  const bankOutflowPaise = periodOutflows
    .filter((r) => r.paymentMode !== "cash")
    .reduce((s, r) => s + r.amountPaise, 0);
  const cashOutflowPaise = periodOutflows
    .filter((r) => r.paymentMode === "cash")
    .reduce((s, r) => s + r.amountPaise, 0);

  // Sum payment allocations for period's verified payments to derive exact overpayment -> advance
  const allocByPayment = new Map<string, number>();
  const verifiedIds = verifiedPayments.map((p) => p.id);
  for (let i = 0; i < verifiedIds.length; i += 50) {
    const aRows = await db
      .select({
        paymentId: paymentAllocations.paymentId,
        amountPaise: paymentAllocations.amountPaise,
      })
      .from(paymentAllocations)
      .where(inArray(paymentAllocations.paymentId, verifiedIds.slice(i, i + 50)));
    for (const ar of aRows) {
      allocByPayment.set(ar.paymentId, (allocByPayment.get(ar.paymentId) ?? 0) + ar.amountPaise);
    }
  }
  const overpaymentByFlat = new Map<string, number>();
  for (const p of verifiedPayments) {
    const alloc = allocByPayment.get(p.id) ?? 0;
    const over = Math.max(0, p.amountPaise - alloc);
    if (over > 0) {
      overpaymentByFlat.set(p.flatId, (overpaymentByFlat.get(p.flatId) ?? 0) + over);
    }
  }

  // Also load current/future deltas when there is no previous closing, so opening advance
  // can be reconstructed accurately (e.g. ₹5,000 opening advance - ₹1,800 bill = ₹3,200, not ₹0)
  let nonClosedAdvanceDeltaByFlat = new Map<string, number>();
  if (!prevClosing) {
    const [curFutBills, curFutAdjs, curFutAllocs] = await Promise.all([
      db
        .select({ flatId: bills.flatId, period: bills.period, advanceAppliedPaise: bills.advanceAppliedPaise })
        .from(bills)
        .where(eq(bills.societyId, societyId)),
      db
        .select({
          flatId: billingAdjustments.flatId,
          targetFlatId: billingAdjustments.targetFlatId,
          kind: billingAdjustments.kind,
          openPeriod: billingAdjustments.openPeriod,
          amountPaise: billingAdjustments.amountPaise,
          advanceDeltaPaise: billingAdjustments.advanceDeltaPaise,
        })
        .from(billingAdjustments)
        .where(and(eq(billingAdjustments.societyId, societyId), eq(billingAdjustments.status, "approved"))),
      db
        .select({
          paymentId: paymentAllocations.paymentId,
          amountPaise: paymentAllocations.amountPaise,
        })
        .from(paymentAllocations)
        .where(eq(paymentAllocations.societyId, societyId)),
    ]);
    const allAllocMap = new Map<string, number>();
    for (const a of curFutAllocs) {
      allAllocMap.set(a.paymentId, (allAllocMap.get(a.paymentId) ?? 0) + a.amountPaise);
    }
    const addDelta = (fid: string, delta: number) => {
      nonClosedAdvanceDeltaByFlat.set(fid, (nonClosedAdvanceDeltaByFlat.get(fid) ?? 0) + delta);
    };
    for (const bRow of curFutBills) {
      if (bRow.period >= period && bRow.advanceAppliedPaise > 0) {
        addDelta(bRow.flatId, -bRow.advanceAppliedPaise);
      }
    }
    for (const pRow of allVerified) {
      const linkedPeriod = pRow.billId ? billPeriodById.get(pRow.billId) : undefined;
      const pPeriod = pRow.bankTxnDate ? pRow.bankTxnDate.slice(0, 7) : linkedPeriod || (pRow.verifiedAt || pRow.createdAt).slice(0, 7);
      if (pPeriod >= period) {
        const over = Math.max(0, pRow.amountPaise - (allAllocMap.get(pRow.id) ?? 0));
        if (over > 0) addDelta(pRow.flatId, over);
      }
    }
    for (const aRow of curFutAdjs) {
      if (aRow.openPeriod < period) continue;
      if ((aRow.kind === "advance_refund" || aRow.kind === "advance_transfer") && aRow.flatId) {
        addDelta(aRow.flatId, -aRow.amountPaise);
      }
      if (aRow.kind === "credit_adjustment" && aRow.flatId && aRow.advanceDeltaPaise > 0) {
        addDelta(aRow.flatId, aRow.advanceDeltaPaise);
      }
      if (aRow.kind === "advance_transfer" && aRow.targetFlatId && aRow.advanceDeltaPaise > 0) {
        addDelta(aRow.targetFlatId, aRow.advanceDeltaPaise);
      }
    }
  }

  let totalBilledPaise = 0;
  let totalPenaltyPaise = 0;
  let totalPendingPaise = 0;
  let totalAdvancePaise = 0;

  const flatSnapshots = flatRows.map((f) => {
    const b = billByFlat.get(f.id);
    const prev = prevFlatMap.get(f.id);
    const usePrevClosing = prev && prevClosing?.period === immediatePrevPeriod;
    const openingBalancePaise = usePrevClosing
      ? prev.closingArrearsPaise - prev.closingAdvancePaise
      : b
        ? b.arrearsPaise - b.advanceAppliedPaise
        : prev
          ? prev.closingArrearsPaise - prev.closingAdvancePaise
          : 0;
    const billedPaise = b ? b.totalPaise : 0;
    const penaltyPaise = b ? b.interestPaise : 0;
    const collectedPaise = collectedByFlat.get(f.id) ?? 0;

    // Pending reversal/debit: count only adjustments that actually entered the
    // pending-debit column (marker set at approve) and were not consumed by this
    // period's bill generation (marker stamped with the generation period).
    // Direct-to-bill adjustments have no marker and are already in bill arrears —
    // counting them here double-counted after rollover; ignoring the marker beside
    // an active bill made pending debit disappear.
    const pendingDebitInPeriod = periodAdjRows
      .filter(
        (a) =>
          (a.kind === "reversal" || a.kind === "debit_adjustment") &&
          a.flatId === f.id &&
          a.pendingDebitAppliedPeriod !== null &&
          a.pendingDebitAppliedPeriod !== period,
      )
      .reduce((s, a) => s + a.amountPaise, 0);

    let closingArrearsPaise = 0;
    if (b) {
      closingArrearsPaise =
        Math.max(0, b.totalPaise + b.arrearsPaise + b.interestPaise - b.paidPaise) +
        pendingDebitInPeriod;
    } else if (openingBalancePaise > 0 || pendingDebitInPeriod > 0) {
      closingArrearsPaise = Math.max(0, Math.max(0, openingBalancePaise) + pendingDebitInPeriod - collectedPaise);
    }

    // Period-ledger advance calculation (never leaks future months into earlier previews)
    const openingAdvancePaise = usePrevClosing
      ? prev.closingAdvancePaise
      : prev
        ? prev.closingAdvancePaise
        : Math.max(0, Number(f.advancePaise ?? 0) - (nonClosedAdvanceDeltaByFlat.get(f.id) ?? 0));
    const overpaymentInPeriod = overpaymentByFlat.get(f.id) ?? 0;
    const creditToAdvance =
      periodAdjRows
        .filter((a) => a.kind === "credit_adjustment" && a.flatId === f.id)
        .reduce((s, a) => s + a.advanceDeltaPaise, 0) +
      periodAdjRows
        .filter((a) => a.kind === "advance_transfer" && a.targetFlatId === f.id)
        .reduce((s, a) => s + a.advanceDeltaPaise, 0);
    const advanceAppliedInPeriod = b ? b.advanceAppliedPaise : 0;
    const advanceOutInPeriod = periodAdjRows
      .filter(
        (a) => (a.kind === "advance_refund" || a.kind === "advance_transfer") && a.flatId === f.id,
      )
      .reduce((s, a) => s + a.amountPaise, 0);
    const closingAdvancePaise = Math.max(
      0,
      openingAdvancePaise +
        overpaymentInPeriod +
        creditToAdvance -
        advanceAppliedInPeriod -
        advanceOutInPeriod,
    );

    totalBilledPaise += billedPaise;
    totalPenaltyPaise += penaltyPaise;
    totalPendingPaise += closingArrearsPaise;
    totalAdvancePaise += closingAdvancePaise;

    return {
      flatId: f.id,
      flatNo: f.flatNo,
      openingBalancePaise,
      billedPaise,
      penaltyPaise,
      collectedPaise,
      closingArrearsPaise,
      closingAdvancePaise,
    };
  });

  const prevTotals = prevClosing
    ? (JSON.parse(prevClosing.totalsJson) as { bankBalancePaise?: number; cashBalancePaise?: number })
    : { bankBalancePaise: 0, cashBalancePaise: 0 };

  const totals = {
    totalBilledPaise,
    totalPenaltyPaise,
    totalCollectedPaise,
    totalPendingPaise,
    totalAdvancePaise,
    totalExpensesPaise,
    bankBalancePaise:
      (prevTotals.bankBalancePaise ?? 0) + bankInflowPaise - bankExpensesPaise - bankOutflowPaise,
    cashBalancePaise:
      (prevTotals.cashBalancePaise ?? 0) + cashInflowPaise - cashExpensesPaise - cashOutflowPaise,
  };

  return { totals, flatSnapshots };
}

billingRoutes.get("/month-close", requireRole("chairman", "treasurer"), async (c) => {
  const auth = c.get("auth");
  const period = c.req.query("period")?.trim() || getIstToday().slice(0, 7);
  const db = drizzle(c.env.DB);

  const [closings, adjustmentsRaw, livePreview, closed, societyFlats, verifiedPayRows] =
    await Promise.all([
      db
        .select({
          id: monthClosings.id,
          period: monthClosings.period,
          version: monthClosings.version,
          status: monthClosings.status,
          totalsJson: monthClosings.totalsJson,
          flatSnapshotsJson: monthClosings.flatSnapshotsJson,
          proposedAt: monthClosings.proposedAt,
          approvedAt: monthClosings.approvedAt,
          reopenedAt: monthClosings.reopenedAt,
          reopenReason: monthClosings.reopenReason,
          proposedBy: monthClosings.proposedBy,
          approvedBy: monthClosings.approvedBy,
        })
        .from(monthClosings)
        .where(eq(monthClosings.societyId, auth.societyId))
        .orderBy(desc(monthClosings.period), desc(monthClosings.version)),
      db
        .select({
          id: billingAdjustments.id,
          flatId: billingAdjustments.flatId,
          targetFlatId: billingAdjustments.targetFlatId,
          flatNo: flats.flatNo,
          kind: billingAdjustments.kind,
          targetPeriod: billingAdjustments.targetPeriod,
          openPeriod: billingAdjustments.openPeriod,
          amountPaise: billingAdjustments.amountPaise,
          paymentMode: billingAdjustments.paymentMode,
          reason: billingAdjustments.reason,
          status: billingAdjustments.status,
          proposedBy: billingAdjustments.proposedBy,
          proposedAt: billingAdjustments.proposedAt,
          approvedBy: billingAdjustments.approvedBy,
          approvedAt: billingAdjustments.approvedAt,
        })
        .from(billingAdjustments)
        .leftJoin(flats, eq(billingAdjustments.flatId, flats.id))
        .where(eq(billingAdjustments.societyId, auth.societyId))
        .orderBy(desc(billingAdjustments.proposedAt)),
      buildMonthSnapshot(db, auth.societyId, period),
      isPeriodClosed(db, auth.societyId, period),
      db
        .select({ id: flats.id, flatNo: flats.flatNo })
        .from(flats)
        .where(and(eq(flats.societyId, auth.societyId), isNull(flats.deletedAt))),
      db
        .select({
          id: payments.id,
          flatId: payments.flatId,
          amountPaise: payments.amountPaise,
          method: payments.method,
          utr: payments.utr,
          receiptNo: payments.receiptNo,
          bankTxnDate: payments.bankTxnDate,
          billPeriod: bills.period,
          verifiedAt: payments.verifiedAt,
        })
        .from(payments)
        .leftJoin(bills, eq(payments.billId, bills.id))
        .where(and(eq(payments.societyId, auth.societyId), eq(payments.status, "verified")))
        .orderBy(desc(payments.verifiedAt))
        .limit(300),
    ]);

  const flatNoMap = new Map(societyFlats.map((f) => [f.id, f.flatNo]));
  const adjustments = adjustmentsRaw.map((a) => ({
    ...a,
    targetFlatNo: a.targetFlatId ? flatNoMap.get(a.targetFlatId) ?? null : null,
  }));

  const modeSets = new Map<string, Set<"bank" | "cash">>();
  for (const vp of verifiedPayRows) {
    const pPeriod = vp.billPeriod || vp.verifiedAt?.slice(0, 7);
    if (!pPeriod) continue;
    const key = `${vp.flatId}:${pPeriod}`;
    const set = modeSets.get(key) ?? new Set<"bank" | "cash">();
    set.add(vp.method === "cash" ? "cash" : "bank");
    modeSets.set(key, set);
  }
  const paymentModeHints: Record<string, "bank" | "cash" | "mixed"> = {};
  for (const [k, s] of modeSets.entries()) {
    paymentModeHints[k] = s.size === 1 ? (s.has("cash") ? "cash" : "bank") : "mixed";
  }

  const userIds = Array.from(
    new Set(
      closings
        .flatMap((cl) => [cl.proposedBy, cl.approvedBy])
        .filter((x): x is string => Boolean(x)),
    ),
  );
  const nameMap = new Map<string, string>();
  if (userIds.length > 0) {
    const uRows = await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(inArray(users.id, userIds));
    for (const u of uRows) nameMap.set(u.id, u.name);
  }

  return c.json({
    period,
    isClosed: closed,
    livePreview,
    closings: closings.map((cl) => ({
      ...cl,
      proposedByName: nameMap.get(cl.proposedBy) || "Committee",
      approvedByName: cl.approvedBy ? nameMap.get(cl.approvedBy) || "Committee" : null,
      totals: JSON.parse(cl.totalsJson),
      flatSnapshots: JSON.parse(cl.flatSnapshotsJson),
    })),
    adjustments,
    paymentModeHints,
    verifiedPayments: verifiedPayRows.map((vp) => ({
      id: vp.id,
      flatId: vp.flatId,
      flatNo: flatNoMap.get(vp.flatId) ?? "",
      amountPaise: vp.amountPaise,
      method: vp.method,
      utr: vp.utr,
      receiptNo: vp.receiptNo,
      period: vp.bankTxnDate?.slice(0, 7) || vp.billPeriod || vp.verifiedAt?.slice(0, 7) || "",
    })),
  });
});

async function computeSnapshotHash(totals: Record<string, unknown>, flatSnapshots: unknown): Promise<string> {
  const { snapshotHash: _ignored, ...cleanTotals } = totals;
  const buf = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify({ totals: cleanTotals, flatSnapshots })),
  );
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

billingRoutes.post("/month-close/propose", requireRole("chairman", "treasurer"), async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{ period?: string; overrideReason?: string }>();
  const period = body.period?.trim();
  if (!period || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    return c.json({ error: "BAD_REQUEST", message: "period must be YYYY-MM (01-12)" }, 400);
  }

  const db = drizzle(c.env.DB);
  const prevCheck = await checkPreviousMonthClosed(db, auth.societyId, period, auth.role, body.overrideReason);
  if (!prevCheck.ok) {
    return c.json(
      {
        error: "PREVIOUS_MONTH_OPEN",
        message: `Previous month ${prevCheck.prevPeriod} is not closed yet. Close ${prevCheck.prevPeriod} first (or Chairman can override with a reason).`,
      },
      409,
    );
  }
  if (prevCheck.overridden) {
    await writeAuditLog(db, {
      societyId: auth.societyId,
      userId: auth.sub,
      action: "month_close.skipped_month_override",
      entity: "month_closing",
      entityId: period,
      diff: {
        actorRole: auth.role,
        period,
        skippedPrevPeriod: prevCheck.prevPeriod,
        reason: prevCheck.overrideReason,
      },
    });
  }
  const existing = await db
    .select({ id: monthClosings.id, version: monthClosings.version, status: monthClosings.status })
    .from(monthClosings)
    .where(and(eq(monthClosings.societyId, auth.societyId), eq(monthClosings.period, period)))
    .orderBy(desc(monthClosings.version));

  if (existing.some((e) => e.status === "approved" || e.status === "proposed")) {
    return c.json(
      { error: "CONFLICT", message: `Month ${period} already has an active or proposed closing.` },
      409,
    );
  }

  const nextVersion = existing.length > 0 ? existing[0].version + 1 : 1;
  const snapshot = await buildMonthSnapshot(db, auth.societyId, period);
  const snapshotHash = await computeSnapshotHash(snapshot.totals as unknown as Record<string, unknown>, snapshot.flatSnapshots);
  const id = newId();
  const now = nowIso();

  await db.insert(monthClosings).values({
    id,
    societyId: auth.societyId,
    period,
    version: nextVersion,
    status: "proposed",
    totalsJson: JSON.stringify({ ...snapshot.totals, snapshotHash }),
    flatSnapshotsJson: JSON.stringify(snapshot.flatSnapshots),
    proposedBy: auth.sub,
    proposedAt: now,
  });

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "month_close.propose",
    entity: "month_closing",
    entityId: id,
    diff: {
      actorRole: auth.role,
      period,
      version: nextVersion,
      totalBilledPaise: snapshot.totals.totalBilledPaise,
      totalCollectedPaise: snapshot.totals.totalCollectedPaise,
      totalPendingPaise: snapshot.totals.totalPendingPaise,
    },
  });

  return c.json({ ok: true, id, period, version: nextVersion, status: "proposed" }, 201);
});

billingRoutes.post("/opening-balances/propose", requireRole("chairman", "treasurer"), async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    period?: string;
    bankBalancePaise?: number;
    cashBalancePaise?: number;
    rows?: Array<{ flatId: string; arrearsPaise?: number; advancePaise?: number }>;
  }>();

  const period = body.period?.trim();
  if (!period || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    return c.json({ error: "BAD_REQUEST", message: "period must be YYYY-MM (01-12)" }, 400);
  }

  const db = drizzle(c.env.DB);
  const existing = await db
    .select({ id: monthClosings.id, version: monthClosings.version, status: monthClosings.status })
    .from(monthClosings)
    .where(and(eq(monthClosings.societyId, auth.societyId), eq(monthClosings.period, period)))
    .orderBy(desc(monthClosings.version));

  if (existing.some((e) => e.status === "approved" || e.status === "proposed")) {
    return c.json(
      { error: "CONFLICT", message: `Month ${period} already has an active or proposed closing.` },
      409,
    );
  }

  const flatRows = await db
    .select({ id: flats.id, flatNo: flats.flatNo })
    .from(flats)
    .where(and(eq(flats.societyId, auth.societyId), isNull(flats.deletedAt)))
    .orderBy(flats.flatNo);

  const validFlatIds = new Set(flatRows.map((f) => f.id));
  const MAX_PAISE = 100_00_00_000;
  const inputByFlat = new Map<string, { flatId: string; arrearsPaise?: number; advancePaise?: number }>();
  for (const r of body.rows ?? []) {
    if (!r || typeof r.flatId !== "string" || !validFlatIds.has(r.flatId)) {
      return c.json({ error: "BAD_REQUEST", message: "Opening balance contains an unknown or invalid flat" }, 400);
    }
    if (inputByFlat.has(r.flatId)) {
      return c.json({ error: "BAD_REQUEST", message: "Duplicate flat row in opening balances" }, 400);
    }
    const rawArrears = r.arrearsPaise ?? 0;
    const rawAdvance = r.advancePaise ?? 0;
    if (
      !Number.isSafeInteger(rawArrears) ||
      rawArrears < 0 ||
      rawArrears > MAX_PAISE ||
      !Number.isSafeInteger(rawAdvance) ||
      rawAdvance < 0 ||
      rawAdvance > MAX_PAISE
    ) {
      return c.json(
        { error: "BAD_REQUEST", message: "Opening arrears/advance must be non-negative safe integers in paise" },
        400,
      );
    }
    if (rawArrears > 0 && rawAdvance > 0) {
      return c.json(
        { error: "BAD_REQUEST", message: "A flat cannot have both arrears and advance simultaneously" },
        400,
      );
    }
    inputByFlat.set(r.flatId, { flatId: r.flatId, arrearsPaise: rawArrears, advancePaise: rawAdvance });
  }

  let totalPendingPaise = 0;
  let totalAdvancePaise = 0;

  const flatSnapshots = flatRows.map((f) => {
    const inp = inputByFlat.get(f.id);
    const arrearsPaise = inp?.arrearsPaise ?? 0;
    const advancePaise = inp?.advancePaise ?? 0;
    totalPendingPaise += arrearsPaise;
    totalAdvancePaise += advancePaise;
    return {
      flatId: f.id,
      flatNo: f.flatNo,
      openingBalancePaise: 0,
      billedPaise: 0,
      penaltyPaise: 0,
      collectedPaise: 0,
      closingArrearsPaise: arrearsPaise,
      closingAdvancePaise: advancePaise,
    };
  });

  const bankBalancePaise = body.bankBalancePaise ?? 0;
  const cashBalancePaise = body.cashBalancePaise ?? 0;
  if (
    !Number.isSafeInteger(bankBalancePaise) ||
    Math.abs(bankBalancePaise) > MAX_PAISE ||
    !Number.isSafeInteger(cashBalancePaise) ||
    Math.abs(cashBalancePaise) > MAX_PAISE
  ) {
    return c.json(
      { error: "BAD_REQUEST", message: "Opening bank/cash balances must be safe integers in paise" },
      400,
    );
  }
  const totals = {
    isOpeningBaseline: true,
    totalBilledPaise: 0,
    totalPenaltyPaise: 0,
    totalCollectedPaise: 0,
    totalPendingPaise,
    totalAdvancePaise,
    totalExpensesPaise: 0,
    bankBalancePaise,
    cashBalancePaise,
  };
  const snapshotHash = await computeSnapshotHash(
    totals as unknown as Record<string, unknown>,
    flatSnapshots,
  );

  const nextVersion = existing.length > 0 ? existing[0].version + 1 : 1;
  const id = newId();
  const now = nowIso();

  await db.insert(monthClosings).values({
    id,
    societyId: auth.societyId,
    period,
    version: nextVersion,
    status: "proposed",
    totalsJson: JSON.stringify({ ...totals, snapshotHash }),
    flatSnapshotsJson: JSON.stringify(flatSnapshots),
    proposedBy: auth.sub,
    proposedAt: now,
  });

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "month_close.opening_propose",
    entity: "month_closing",
    entityId: id,
    diff: {
      actorRole: auth.role,
      period,
      version: nextVersion,
      totalPendingPaise,
      totalAdvancePaise,
      bankBalancePaise,
      cashBalancePaise,
    },
  });

  return c.json({ ok: true, id, period, version: nextVersion, status: "proposed" }, 201);
});

billingRoutes.post("/month-close/:id/approve", requireRole("chairman", "treasurer"), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const db = drizzle(c.env.DB);

  const [closing] = await db
    .select()
    .from(monthClosings)
    .where(and(eq(monthClosings.societyId, auth.societyId), eq(monthClosings.id, id)))
    .limit(1);

  if (!closing) {
    return c.json({ error: "NOT_FOUND", message: "Month closing proposal not found" }, 404);
  }
  if (closing.status !== "proposed") {
    return c.json({ error: "CONFLICT", message: "Closing is already processed" }, 409);
  }
  if (closing.proposedBy === auth.sub) {
    const otherApprovers = await db
      .select({ id: societyMembers.id })
      .from(societyMembers)
      .where(
        and(
          eq(societyMembers.societyId, auth.societyId),
          sql`${societyMembers.role} IN ('chairman', 'treasurer')`,
          sql`${societyMembers.userId} != ${auth.sub}`,
        ),
      )
      .limit(1);
    if (otherApprovers.length > 0) {
      return c.json(
        {
          error: "FORBIDDEN",
          message: "Maker-checker rule: another office bearer (Chairman/Treasurer) must approve month close.",
        },
        403,
      );
    }
  }

  const now = nowIso();
  const totals = JSON.parse(closing.totalsJson) as Record<string, unknown> & {
    isOpeningBaseline?: boolean;
    openingAppliedAt?: string;
    snapshotHash?: string;
  };
  const flatSnapshots = JSON.parse(closing.flatSnapshotsJson) as Array<{
    flatId: string;
    flatNo: string;
    closingArrearsPaise: number;
    closingAdvancePaise: number;
  }>;

  // Strong period fingerprint: weighted, period-scoped sums over every table that
  // feeds the snapshot. Computed once here and re-checked inside the approve batch,
  // so a payment/expense/adjustment landing between rebuild and claim aborts the
  // approve instead of locking stale totals. Compensating changes would have to
  // preserve every weighted sum simultaneously. Opening baselines get the same
  // guard (their flat/bill reads below must not go stale mid-approve).
  const fpSql = sql`(
    (SELECT COUNT(*) || ':' || COALESCE(SUM(total_paise*31 + arrears_paise*17 + interest_paise*13 + paid_paise*7 + advance_applied_paise*3 + CASE status WHEN 'paid' THEN 101 WHEN 'part_paid' THEN 103 WHEN 'rolled_over' THEN 107 ELSE 109 END), 0)
       FROM bills WHERE society_id = ${auth.societyId} AND period = ${closing.period})
    || '|' ||
    (SELECT COUNT(*) || ':' || COALESCE(SUM(amount_paise*3 + length(COALESCE(utr, ''))), 0)
       FROM payments WHERE society_id = ${auth.societyId} AND status = 'verified'
         AND (substr(COALESCE(bank_txn_date, verified_at, created_at), 1, 7) = ${closing.period}
              OR EXISTS (SELECT 1 FROM bills b WHERE b.id = payments.bill_id AND b.period = ${closing.period})))
    || '|' ||
    (SELECT COUNT(*) || ':' || COALESCE(SUM(amount_paise*5), 0)
       FROM expenses WHERE society_id = ${auth.societyId} AND status = 'paid'
         AND substr(COALESCE(paid_at, expense_date), 1, 7) = ${closing.period})
    || '|' ||
    (SELECT COUNT(*) || ':' || COALESCE(SUM(amount_paise*7 + advance_delta_paise*3 + length(COALESCE(pending_debit_applied_period, ''))), 0)
       FROM billing_adjustments WHERE society_id = ${auth.societyId}
         AND open_period = ${closing.period} AND status = 'approved')
    || '|' ||
    (SELECT COUNT(*) || ':' || COALESCE(SUM(advance_paise*11 + pending_debit_paise*5), 0)
       FROM flats WHERE society_id = ${auth.societyId} AND deleted_at IS NULL)
    || '|' ||
    (SELECT COUNT(*) || ':' || COALESCE(SUM(pa.amount_paise), 0)
       FROM payment_allocations pa JOIN bills b ON b.id = pa.bill_id
       WHERE pa.society_id = ${auth.societyId} AND b.period = ${closing.period})
  )`;
  const [fpRow] = await db
    .select({ fp: sql<string>`${fpSql}` })
    .from(societies)
    .where(eq(societies.id, auth.societyId))
    .limit(1);

  if (!totals.isOpeningBaseline) {
    const fresh = await buildMonthSnapshot(db, auth.societyId, closing.period);
    const { snapshotHash: storedHash, ...proposedCleanTotals } = totals;
    const proposedHash =
      storedHash ?? (await computeSnapshotHash(proposedCleanTotals, flatSnapshots));
    const freshHash = await computeSnapshotHash(
      fresh.totals as unknown as Record<string, unknown>,
      fresh.flatSnapshots,
    );
    if (proposedHash !== freshHash) {
      return c.json(
        {
          error: "STALE_SNAPSHOT",
          message:
            "Month data changed after this close was proposed. Cancel or reject and re-propose before approving.",
          proposedTotals: proposedCleanTotals,
          freshTotals: fresh.totals,
        },
        409,
      );
    }
  }

  const periodFingerprintGuard = db
    .select({
      ok: sql<number>`CASE WHEN ${fpSql} != ${String(fpRow?.fp ?? "")} THEN json(char(33)) ELSE 1 END`,
    })
    .from(societies)
    .where(eq(societies.id, auth.societyId)) as unknown as BatchItem<"sqlite">;

  const openingAppliedByFlat = totals.isOpeningBaseline
    ? Object.fromEntries(flatSnapshots.map((f) => [f.flatId, f.closingAdvancePaise || 0]))
    : undefined;
  const updatedTotalsJson = totals.isOpeningBaseline
    ? JSON.stringify({ ...totals, openingAppliedAt: now, openingAppliedByFlat })
    : closing.totalsJson;

  const guard = db
    .select({ ok: sql<number>`CASE WHEN changes() = 0 THEN json(char(33)) ELSE 1 END` })
    .from(societies)
    .where(eq(societies.id, auth.societyId)) as unknown as BatchItem<"sqlite">;

  // Single atomic db.batch: claim + guard (including totalsJson match & live fingerprint) + opening bills/advance deltas + audit
  const batchStmts: BatchItem<"sqlite">[] = [
    ...(periodFingerprintGuard ? [periodFingerprintGuard] : []),
    db
      .update(monthClosings)
      .set({ status: "approved", approvedBy: auth.sub, approvedAt: now, totalsJson: updatedTotalsJson })
      .where(
        and(
          eq(monthClosings.societyId, auth.societyId),
          eq(monthClosings.id, id),
          eq(monthClosings.status, "proposed"),
          eq(monthClosings.totalsJson, closing.totalsJson),
        ),
      ),
    guard,
  ];

  if (totals.isOpeningBaseline) {
    const priorClosings = await db
      .select({
        id: monthClosings.id,
        totalsJson: monthClosings.totalsJson,
        flatSnapshotsJson: monthClosings.flatSnapshotsJson,
      })
      .from(monthClosings)
      .where(
        and(
          eq(monthClosings.societyId, auth.societyId),
          eq(monthClosings.period, closing.period),
          eq(monthClosings.status, "superseded"),
        ),
      )
      .orderBy(desc(monthClosings.version));

    const prevAppliedAdvanceByFlat = new Map<string, number>();
    for (const pc of priorClosings) {
      try {
        const pt = JSON.parse(pc.totalsJson) as {
          isOpeningBaseline?: boolean;
          openingAppliedAt?: string;
          openingAppliedByFlat?: Record<string, number>;
        };
        if (pt.isOpeningBaseline && pt.openingAppliedAt) {
          const pSnaps = JSON.parse(pc.flatSnapshotsJson) as Array<{
            flatId: string;
            closingAdvancePaise: number;
          }>;
          for (const ps of pSnaps) {
            const perFlat =
              pt.openingAppliedByFlat && Object.prototype.hasOwnProperty.call(pt.openingAppliedByFlat, ps.flatId)
                ? pt.openingAppliedByFlat[ps.flatId]
                : ps.closingAdvancePaise || 0;
            prevAppliedAdvanceByFlat.set(ps.flatId, perFlat);
          }
          break;
        }
      } catch {
        // ignore malformed prior
      }
    }

    const existingPeriodBills = await db
      .select({
        id: bills.id,
        flatId: bills.flatId,
        paidPaise: bills.paidPaise,
        status: bills.status,
        billNo: bills.billNo,
        totalPaise: bills.totalPaise,
        arrearsPaise: bills.arrearsPaise,
        interestPaise: bills.interestPaise,
      })
      .from(bills)
      .where(and(eq(bills.societyId, auth.societyId), eq(bills.period, closing.period)));
    const billByFlat = new Map(existingPeriodBills.map((b) => [b.flatId, b]));

    // Never write opening arrears onto a paid/rolled-over bill (resurrects or
    // double-counts). Block the whole approve; committee books an adjustment instead.
    const settledConflict = flatSnapshots.find((f) => {
      const b = billByFlat.get(f.flatId);
      return f.closingArrearsPaise > 0 && b && (b.status === "paid" || b.status === "rolled_over" || b.status === "cancelled");
    });
    if (settledConflict) {
      return c.json(
        {
          error: "CONFLICT",
          message: `Flat ${settledConflict.flatNo} already has a ${billByFlat.get(settledConflict.flatId)?.status} bill for ${closing.period}. Book opening arrears as an adjustment in an open month instead.`,
        },
        409,
      );
    }
    const dueDate = getLastDayOfMonth(closing.period);

    for (const f of flatSnapshots) {
      const existingBill = billByFlat.get(f.flatId);
      if (f.closingArrearsPaise > 0 && !existingBill) {
        batchStmts.push(
          db
            .insert(bills)
            .values({
              id: newId(),
              societyId: auth.societyId,
              flatId: f.flatId,
              period: closing.period,
              billNo: `${closing.period}-${f.flatNo}-OPEN`,
              totalPaise: 0,
              arrearsPaise: f.closingArrearsPaise,
              interestPaise: 0,
              paidPaise: 0,
              advanceAppliedPaise: 0,
              penaltyAppliedAt: now,
              dueDate,
              status: "issued",
              createdBy: auth.sub,
              createdAt: now,
            })
            .onConflictDoNothing(),
          guard,
        );
      } else if (existingBill && existingBill.paidPaise === 0 && (f.closingArrearsPaise > 0 || existingBill.billNo.endsWith("-OPEN"))) {
        batchStmts.push(
          db
            .update(bills)
            .set({ arrearsPaise: f.closingArrearsPaise })
            .where(
              and(
                eq(bills.id, existingBill.id),
                eq(bills.paidPaise, 0),
                eq(bills.totalPaise, existingBill.totalPaise),
                eq(bills.arrearsPaise, existingBill.arrearsPaise),
                eq(bills.interestPaise, existingBill.interestPaise),
                sql`${bills.status} NOT IN ('paid', 'rolled_over', 'cancelled')`,
              ),
            ),
          guard,
        );
      } else if (existingBill && existingBill.paidPaise > 0) {
        // Guard against concurrent payment modifying paidPaise mid-approve
        batchStmts.push(
          db
            .update(bills)
            .set({
              arrearsPaise: f.closingArrearsPaise,
              status: sql`CASE WHEN ${bills.paidPaise} >= ${bills.totalPaise} + ${f.closingArrearsPaise} + ${bills.interestPaise} THEN 'paid' ELSE 'part_paid' END`,
            })
            .where(
              and(
                eq(bills.id, existingBill.id),
                eq(bills.paidPaise, existingBill.paidPaise),
                eq(bills.totalPaise, existingBill.totalPaise),
                eq(bills.arrearsPaise, existingBill.arrearsPaise),
                eq(bills.interestPaise, existingBill.interestPaise),
                sql`${bills.status} NOT IN ('paid', 'rolled_over', 'cancelled')`,
              ),
            ),
          guard,
        );
      }
      const prevAdv = prevAppliedAdvanceByFlat.get(f.flatId) ?? 0;
      const deltaAdv = f.closingAdvancePaise - prevAdv;
      if (deltaAdv > 0) {
        batchStmts.push(
          db
            .update(flats)
            .set({ advancePaise: sql`${flats.advancePaise} + ${deltaAdv}` })
            .where(and(eq(flats.societyId, auth.societyId), eq(flats.id, f.flatId))),
        );
      } else if (deltaAdv < 0) {
        const reduce = Math.abs(deltaAdv);
        batchStmts.push(
          db
            .update(flats)
            .set({ advancePaise: sql`${flats.advancePaise} - ${reduce}` })
            .where(
              and(
                eq(flats.societyId, auth.societyId),
                eq(flats.id, f.flatId),
                sql`${flats.advancePaise} >= ${reduce}`,
              ),
            ),
          guard,
        );
      }
    }
  }

  batchStmts.push(
    db.insert(auditLog).values({
      id: newId(),
      societyId: auth.societyId,
      userId: auth.sub,
      action: "month_close.approve",
      entity: "month_closing",
      entityId: id,
      diffJson: JSON.stringify({
        actorRole: auth.role,
        period: closing.period,
        version: closing.version,
      }),
      createdAt: now,
    }),
  );

  try {
    await db.batch(batchStmts as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
  } catch (err) {
    if ((err as Error).message.includes("malformed JSON")) {
      return c.json(
        { error: "CONFLICT", message: "Closing already processed, snapshot changed, or insufficient advance for negative delta." },
        409,
      );
    }
    throw err;
  }

  return c.json({ ok: true, status: "approved" });
});

billingRoutes.post("/adjustments/:id/reject", requireRole("chairman", "treasurer"), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<{ reason?: string }>().catch(() => ({ reason: undefined }));
  const reason = body.reason?.trim() || "Rejected by reviewer";
  const db = drizzle(c.env.DB);

  const [adj] = await db
    .select()
    .from(billingAdjustments)
    .where(and(eq(billingAdjustments.societyId, auth.societyId), eq(billingAdjustments.id, id)))
    .limit(1);

  if (!adj) {
    return c.json({ error: "NOT_FOUND", message: "Adjustment not found" }, 404);
  }
  if (adj.status !== "proposed") {
    return c.json({ error: "CONFLICT", message: "Adjustment already processed" }, 409);
  }
  if (adj.proposedBy === auth.sub) {
    const otherApprovers = await db
      .select({ id: societyMembers.id })
      .from(societyMembers)
      .where(
        and(
          eq(societyMembers.societyId, auth.societyId),
          sql`${societyMembers.role} IN ('chairman', 'treasurer')`,
          sql`${societyMembers.userId} != ${auth.sub}`,
        ),
      )
      .limit(1);
    if (otherApprovers.length > 0) {
      return c.json(
        { error: "FORBIDDEN", message: "Use Cancel to withdraw your own proposal." },
        403,
      );
    }
  }

  const [rejectedAdj] = await db
    .update(billingAdjustments)
    .set({ status: "rejected", approvedBy: auth.sub, approvedAt: nowIso() })
    .where(
      and(
        eq(billingAdjustments.societyId, auth.societyId),
        eq(billingAdjustments.id, id),
        eq(billingAdjustments.status, "proposed"),
      ),
    )
    .returning({ id: billingAdjustments.id });
  if (!rejectedAdj) {
    return c.json({ error: "CONFLICT", message: "Adjustment already processed" }, 409);
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "billing.adjustment_reject",
    entity: "billing_adjustment",
    entityId: id,
    diff: {
      actorRole: auth.role,
      kind: adj.kind,
      openPeriod: adj.openPeriod,
      amountPaise: adj.amountPaise,
      reason,
    },
  });

  return c.json({ ok: true, status: "rejected" });
});

billingRoutes.delete("/adjustments/:id", requireRole("chairman", "treasurer"), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const db = drizzle(c.env.DB);

  const [adj] = await db
    .select()
    .from(billingAdjustments)
    .where(and(eq(billingAdjustments.societyId, auth.societyId), eq(billingAdjustments.id, id)))
    .limit(1);

  if (!adj) {
    return c.json({ error: "NOT_FOUND", message: "Adjustment not found" }, 404);
  }
  if (adj.status !== "proposed") {
    return c.json({ error: "CONFLICT", message: "Only proposed adjustments can be cancelled" }, 409);
  }
  if (adj.proposedBy !== auth.sub && auth.role !== "chairman") {
    return c.json(
      { error: "FORBIDDEN", message: "Only the proposer or Chairman can cancel this adjustment" },
      403,
    );
  }

  const [deletedAdj] = await db
    .delete(billingAdjustments)
    .where(
      and(
        eq(billingAdjustments.societyId, auth.societyId),
        eq(billingAdjustments.id, id),
        eq(billingAdjustments.status, "proposed"),
      ),
    )
    .returning({ id: billingAdjustments.id });
  if (!deletedAdj) {
    return c.json({ error: "CONFLICT", message: "Only proposed adjustments can be cancelled" }, 409);
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "billing.adjustment_cancel",
    entity: "billing_adjustment",
    entityId: id,
    diff: {
      actorRole: auth.role,
      kind: adj.kind,
      openPeriod: adj.openPeriod,
      amountPaise: adj.amountPaise,
    },
  });

  return c.json({ ok: true });
});

billingRoutes.post("/month-close/:id/reject", requireRole("chairman", "treasurer"), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<{ reason?: string }>().catch(() => ({ reason: undefined }));
  const reason = body.reason?.trim() || "Rejected by reviewer";

  const db = drizzle(c.env.DB);
  const [closing] = await db
    .select()
    .from(monthClosings)
    .where(and(eq(monthClosings.societyId, auth.societyId), eq(monthClosings.id, id)))
    .limit(1);

  if (!closing) {
    return c.json({ error: "NOT_FOUND", message: "Month closing proposal not found" }, 404);
  }
  if (closing.status !== "proposed") {
    return c.json({ error: "CONFLICT", message: "Closing is already processed" }, 409);
  }
  if (closing.proposedBy === auth.sub) {
    const otherApprovers = await db
      .select({ id: societyMembers.id })
      .from(societyMembers)
      .where(
        and(
          eq(societyMembers.societyId, auth.societyId),
          sql`${societyMembers.role} IN ('chairman', 'treasurer')`,
          sql`${societyMembers.userId} != ${auth.sub}`,
        ),
      )
      .limit(1);
    if (otherApprovers.length > 0) {
      return c.json(
        { error: "FORBIDDEN", message: "Use Cancel Proposal to withdraw your own proposal." },
        403,
      );
    }
  }

  const [rejectedClose] = await db
    .update(monthClosings)
    .set({
      status: "rejected",
      reopenedBy: auth.sub,
      reopenedAt: nowIso(),
      reopenReason: reason,
    })
    .where(
      and(
        eq(monthClosings.societyId, auth.societyId),
        eq(monthClosings.id, id),
        eq(monthClosings.status, "proposed"),
      ),
    )
    .returning({ id: monthClosings.id });
  if (!rejectedClose) {
    return c.json({ error: "CONFLICT", message: "Closing is already processed" }, 409);
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "month_close.reject",
    entity: "month_closing",
    entityId: id,
    diff: { actorRole: auth.role, period: closing.period, version: closing.version, reason },
  });

  return c.json({ ok: true, status: "rejected" });
});

billingRoutes.delete("/month-close/:id", requireRole("chairman", "treasurer"), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const db = drizzle(c.env.DB);

  const [closing] = await db
    .select()
    .from(monthClosings)
    .where(and(eq(monthClosings.societyId, auth.societyId), eq(monthClosings.id, id)))
    .limit(1);

  if (!closing) {
    return c.json({ error: "NOT_FOUND", message: "Month closing proposal not found" }, 404);
  }
  if (closing.status !== "proposed") {
    return c.json({ error: "CONFLICT", message: "Only proposed month closings can be cancelled" }, 409);
  }
  if (closing.proposedBy !== auth.sub && auth.role !== "chairman") {
    return c.json(
      { error: "FORBIDDEN", message: "Only the proposer or Chairman can cancel this proposal" },
      403,
    );
  }

  const [deletedClose] = await db
    .delete(monthClosings)
    .where(
      and(
        eq(monthClosings.societyId, auth.societyId),
        eq(monthClosings.id, id),
        eq(monthClosings.status, "proposed"),
      ),
    )
    .returning({ id: monthClosings.id });
  if (!deletedClose) {
    return c.json({ error: "CONFLICT", message: "Only proposed month closings can be cancelled" }, 409);
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "month_close.cancel",
    entity: "month_closing",
    entityId: id,
    diff: { actorRole: auth.role, period: closing.period, version: closing.version },
  });

  return c.json({ ok: true });
});

billingRoutes.post("/month-close/:id/reopen", requireRole("chairman"), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<{ reason?: string }>();
  const reason = body.reason?.trim();
  if (!reason) {
    return c.json({ error: "BAD_REQUEST", message: "Reason is required to reopen a closed month" }, 400);
  }

  const db = drizzle(c.env.DB);
  const [closing] = await db
    .select()
    .from(monthClosings)
    .where(and(eq(monthClosings.societyId, auth.societyId), eq(monthClosings.id, id)))
    .limit(1);

  if (!closing) {
    return c.json({ error: "NOT_FOUND", message: "Month closing not found" }, 404);
  }
  if (closing.status !== "approved") {
    return c.json({ error: "CONFLICT", message: "Only an approved closed month can be reopened" }, 409);
  }

  const [laterClosed] = await db
    .select({ period: monthClosings.period })
    .from(monthClosings)
    .where(
      and(
        eq(monthClosings.societyId, auth.societyId),
        eq(monthClosings.status, "approved"),
        sql`${monthClosings.period} > ${closing.period}`,
      ),
    )
    .orderBy(desc(monthClosings.period))
    .limit(1);
  if (laterClosed) {
    return c.json(
      {
        error: "CONFLICT",
        message: `Cannot reopen ${closing.period} while later month ${laterClosed.period} is closed. Reopen later months first.`,
      },
      409,
    );
  }

  const [reopened] = await db
    .update(monthClosings)
    .set({
      status: "superseded",
      reopenedBy: auth.sub,
      reopenedAt: nowIso(),
      reopenReason: reason,
    })
    .where(
      and(
        eq(monthClosings.societyId, auth.societyId),
        eq(monthClosings.id, id),
        eq(monthClosings.status, "approved"),
      ),
    )
    .returning({ id: monthClosings.id });
  if (!reopened) {
    return c.json({ error: "CONFLICT", message: "Only an approved closed month can be reopened" }, 409);
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "month_close.reopen",
    entity: "month_closing",
    entityId: id,
    diff: {
      actorRole: auth.role,
      period: closing.period,
      version: closing.version,
      reason,
    },
  });

  return c.json({ ok: true, status: "superseded" });
});

billingRoutes.post("/month-close/:id/recalculate", requireRole("chairman"), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<{ reason?: string }>().catch(() => ({ reason: undefined }));
  const reason = body.reason?.trim();
  if (!reason) {
    return c.json({ error: "BAD_REQUEST", message: "Reason is required to recalculate a closed month" }, 400);
  }
  const db = drizzle(c.env.DB);

  const [closing] = await db
    .select()
    .from(monthClosings)
    .where(and(eq(monthClosings.societyId, auth.societyId), eq(monthClosings.id, id)))
    .limit(1);

  if (!closing) {
    return c.json({ error: "NOT_FOUND", message: "Month closing not found" }, 404);
  }
  if (closing.status !== "approved") {
    return c.json({ error: "CONFLICT", message: "Only an approved closing can be recalculated" }, 409);
  }

  try {
    const t = JSON.parse(closing.totalsJson) as { isOpeningBaseline?: boolean };
    if (t.isOpeningBaseline) {
      return c.json(
        { error: "CONFLICT", message: "Opening baseline cannot be recalculated; reopen and re-propose instead." },
        409,
      );
    }
  } catch {
    // ignore
  }

  // Maker-checker: proposer cannot self-recalculate when another Chairman/Treasurer exists
  if (closing.proposedBy === auth.sub) {
    const otherApprovers = await db
      .select({ id: societyMembers.id })
      .from(societyMembers)
      .where(
        and(
          eq(societyMembers.societyId, auth.societyId),
          sql`${societyMembers.role} IN ('chairman', 'treasurer')`,
          sql`${societyMembers.userId} != ${auth.sub}`,
        ),
      )
      .limit(1);
    if (otherApprovers.length > 0) {
      return c.json(
        {
          error: "FORBIDDEN",
          message: "Maker-checker rule: another office bearer must recalculate a closing you proposed.",
        },
        403,
      );
    }
  }

  const [laterClosedRecalc] = await db
    .select({ period: monthClosings.period })
    .from(monthClosings)
    .where(
      and(
        eq(monthClosings.societyId, auth.societyId),
        eq(monthClosings.status, "approved"),
        sql`${monthClosings.period} > ${closing.period}`,
      ),
    )
    .orderBy(desc(monthClosings.period))
    .limit(1);
  if (laterClosedRecalc) {
    return c.json(
      {
        error: "CONFLICT",
        message: `Cannot recalculate ${closing.period} while later month ${laterClosedRecalc.period} is closed.`,
      },
      409,
    );
  }

  const snapshot = await buildMonthSnapshot(db, auth.societyId, closing.period);
  const snapshotHash = await computeSnapshotHash(
    snapshot.totals as unknown as Record<string, unknown>,
    snapshot.flatSnapshots,
  );
  const now = nowIso();
  const nextVersion = closing.version + 1;
  const newIdVal = newId();
  const guard = db
    .select({ ok: sql<number>`CASE WHEN changes() = 0 THEN json(char(33)) ELSE 1 END` })
    .from(societies)
    .where(eq(societies.id, auth.societyId)) as unknown as BatchItem<"sqlite">;

  try {
    await db.batch([
      db
        .update(monthClosings)
        .set({
          status: "superseded",
          reopenedBy: auth.sub,
          reopenedAt: now,
          reopenReason: reason,
        })
        .where(
          and(
            eq(monthClosings.societyId, auth.societyId),
            eq(monthClosings.id, id),
            eq(monthClosings.status, "approved"),
          ),
        ),
      guard,
      db.insert(monthClosings).values({
        id: newIdVal,
        societyId: auth.societyId,
        period: closing.period,
        version: nextVersion,
        status: "approved",
        totalsJson: JSON.stringify({ ...snapshot.totals, snapshotHash }),
        flatSnapshotsJson: JSON.stringify(snapshot.flatSnapshots),
        proposedBy: closing.proposedBy,
        proposedAt: closing.proposedAt,
        approvedBy: auth.sub,
        approvedAt: now,
      }),
    ]);
  } catch (err) {
    if ((err as Error).message.includes("malformed JSON")) {
      return c.json({ error: "CONFLICT", message: "Closing already superseded or reopened" }, 409);
    }
    throw err;
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "month_close.recalculate",
    entity: "month_closing",
    entityId: newIdVal,
    diff: {
      actorRole: auth.role,
      period: closing.period,
      oldVersion: closing.version,
      version: nextVersion,
      reason,
      totalBilledPaise: snapshot.totals.totalBilledPaise,
      totalCollectedPaise: snapshot.totals.totalCollectedPaise,
      totalPendingPaise: snapshot.totals.totalPendingPaise,
    },
  });

  return c.json({ ok: true, id: newIdVal, version: nextVersion });
});

billingRoutes.post("/adjustments", requireRole("chairman", "treasurer"), async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    flatId?: string;
    targetFlatId?: string;
    kind?: "advance_refund" | "advance_transfer" | "reversal" | "credit_adjustment" | "debit_adjustment";
    targetPeriod?: string;
    openPeriod?: string;
    originalPaymentId?: string;
    amountPaise?: number;
    paymentMode?: "bank" | "cash";
    reason?: string;
  }>();

  const ALLOWED_KINDS = new Set([
    "advance_refund",
    "advance_transfer",
    "reversal",
    "credit_adjustment",
    "debit_adjustment",
  ]);
  const MAX_PAISE = 100_00_00_000;
  const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
  const rawAmount = body.amountPaise;
  const amountPaise = Number(rawAmount);
  const reason = body.reason?.trim() || "";
  const openPeriod = body.openPeriod?.trim() || getIstToday().slice(0, 7);
  if (!body.flatId || !body.kind || !ALLOWED_KINDS.has(body.kind) || !reason) {
    return c.json(
      { error: "BAD_REQUEST", message: "flatId, valid kind, positive amountPaise, and reason are required" },
      400,
    );
  }
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0 || amountPaise > MAX_PAISE) {
    return c.json(
      { error: "BAD_REQUEST", message: "amountPaise must be a positive safe integer within limits" },
      400,
    );
  }
  if (!PERIOD_RE.test(openPeriod)) {
    return c.json({ error: "BAD_REQUEST", message: "openPeriod must be YYYY-MM (01-12)" }, 400);
  }
  const rawTargetPeriod = body.targetPeriod?.trim() || null;
  if (rawTargetPeriod && !PERIOD_RE.test(rawTargetPeriod)) {
    return c.json({ error: "BAD_REQUEST", message: "targetPeriod must be YYYY-MM (01-12)" }, 400);
  }
  if (body.paymentMode && body.paymentMode !== "bank" && body.paymentMode !== "cash") {
    return c.json({ error: "BAD_REQUEST", message: "paymentMode must be 'bank' or 'cash'" }, 400);
  }

  const db = drizzle(c.env.DB);
  if (await isPeriodClosed(db, auth.societyId, openPeriod)) {
    return c.json(
      { error: "MONTH_CLOSED", message: `Open period ${openPeriod} is closed. Choose an open month.` },
      409,
    );
  }

  const [flat] = await db
    .select({ id: flats.id, flatNo: flats.flatNo })
    .from(flats)
    .where(and(eq(flats.societyId, auth.societyId), eq(flats.id, body.flatId), isNull(flats.deletedAt)))
    .limit(1);
  if (!flat) {
    return c.json({ error: "NOT_FOUND", message: "Flat not found" }, 404);
  }

  let targetFlat: { id: string; flatNo: string } | null = null;
  if (body.kind === "advance_transfer") {
    if (!body.targetFlatId) {
      return c.json(
        { error: "BAD_REQUEST", message: "targetFlatId is required for advance transfer" },
        400,
      );
    }
    if (body.targetFlatId === flat.id) {
      return c.json(
        { error: "BAD_REQUEST", message: "Target flat must be different from source flat" },
        400,
      );
    }
    const [tf] = await db
      .select({ id: flats.id, flatNo: flats.flatNo })
      .from(flats)
      .where(
        and(
          eq(flats.societyId, auth.societyId),
          eq(flats.id, body.targetFlatId),
          isNull(flats.deletedAt),
        ),
      )
      .limit(1);
    if (!tf) {
      return c.json({ error: "NOT_FOUND", message: "Target flat not found in this society" }, 404);
    }
    targetFlat = tf;
  }

  const targetPeriod = body.targetPeriod?.trim() || null;
  let resolvedPaymentMode: "bank" | "cash" = body.paymentMode ?? "bank";
  if (body.kind === "reversal" && !body.originalPaymentId) {
    return c.json(
      {
        error: "BAD_REQUEST",
        message:
          "originalPaymentId is required for reversal so the cap is enforced per original payment. Select the original verified payment.",
      },
      400,
    );
  }
  if (body.kind === "reversal") {
    let origPayment: { id: string; amountPaise: number; method: string } | undefined;
    if (body.originalPaymentId) {
      const [op] = await db
        .select({ id: payments.id, amountPaise: payments.amountPaise, method: payments.method })
        .from(payments)
        .where(
          and(
            eq(payments.societyId, auth.societyId),
            eq(payments.flatId, flat.id),
            eq(payments.id, body.originalPaymentId),
            eq(payments.status, "verified"),
          ),
        )
        .limit(1);
      if (!op) {
        return c.json({ error: "NOT_FOUND", message: "Original verified payment not found for this flat" }, 404);
      }
      origPayment = op;
    }

    const verifiedRows = origPayment
      ? [origPayment]
      : await db
          .select({ id: payments.id, amountPaise: payments.amountPaise, method: payments.method })
          .from(payments)
          .leftJoin(bills, eq(payments.billId, bills.id))
          .where(
            and(
              eq(payments.societyId, auth.societyId),
              eq(payments.flatId, flat.id),
              eq(payments.status, "verified"),
              ...(targetPeriod
                ? [or(eq(bills.period, targetPeriod), like(payments.verifiedAt, `${targetPeriod}%`), like(payments.bankTxnDate, `${targetPeriod}%`))]
                : []),
            ),
          );

    const totalVerifiedPaise = verifiedRows.reduce((s, p) => s + p.amountPaise, 0);
    if (body.paymentMode && origPayment) {
      const origMode = origPayment.method === "cash" ? "cash" : "bank";
      if (body.paymentMode !== origMode) {
        return c.json(
          { error: "BAD_REQUEST", message: `paymentMode must match original payment method (${origMode}).` },
          400,
        );
      }
    }
    if (!body.paymentMode) {
      const mappedModes = new Set(
        (targetPeriod || origPayment ? verifiedRows : []).map((p) =>
          p.method === "cash" ? "cash" : "bank",
        ),
      );
      if (mappedModes.size === 1) {
        resolvedPaymentMode = mappedModes.has("cash") ? "cash" : "bank";
      } else {
        return c.json(
          { error: "BAD_REQUEST", message: "Select Bank or Cash mode for this reversal." },
          400,
        );
      }
    }

    const existingReversals = await db
      .select({ amountPaise: billingAdjustments.amountPaise })
      .from(billingAdjustments)
      .where(
        and(
          eq(billingAdjustments.societyId, auth.societyId),
          eq(billingAdjustments.flatId, flat.id),
          eq(billingAdjustments.kind, "reversal"),
          inArray(billingAdjustments.status, ["proposed", "approved"]),
          ...(origPayment
            ? [
                or(
                  eq(billingAdjustments.originalPaymentId, origPayment.id),
                  isNull(billingAdjustments.originalPaymentId),
                )!,
              ]
            : targetPeriod
              ? [eq(billingAdjustments.targetPeriod, targetPeriod)]
              : []),
        ),
      );
    const alreadyReversedPaise = existingReversals.reduce((s, r) => s + r.amountPaise, 0);
    if (alreadyReversedPaise + amountPaise > totalVerifiedPaise) {
      return c.json(
        {
          error: "CONFLICT",
          message: "Cumulative reversal amount exceeds verified payments for this flat/period.",
        },
        409,
      );
    }
  }

  const id = newId();
  await db.insert(billingAdjustments).values({
    id,
    societyId: auth.societyId,
    flatId: flat.id,
    targetFlatId: targetFlat?.id ?? null,
    kind: body.kind,
    targetPeriod,
    openPeriod,
    originalPaymentId: body.kind === "reversal" && body.originalPaymentId ? body.originalPaymentId : null,
    amountPaise,
    paymentMode: resolvedPaymentMode,
    reason,
    status: "proposed",
    proposedBy: auth.sub,
    proposedAt: nowIso(),
  });

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "billing.adjustment_propose",
    entity: "billing_adjustment",
    entityId: id,
    diff: {
      actorRole: auth.role,
      flatNo: flat.flatNo,
      ...(targetFlat ? { targetFlatNo: targetFlat.flatNo } : {}),
      kind: body.kind,
      openPeriod,
      targetPeriod: body.targetPeriod?.trim() || null,
      amountPaise,
      reason,
    },
  });

  return c.json({ ok: true, id, status: "proposed" }, 201);
});

billingRoutes.post("/adjustments/:id/approve", requireRole("chairman", "treasurer"), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const db = drizzle(c.env.DB);

  const [adj] = await db
    .select()
    .from(billingAdjustments)
    .where(and(eq(billingAdjustments.societyId, auth.societyId), eq(billingAdjustments.id, id)))
    .limit(1);

  if (!adj) {
    return c.json({ error: "NOT_FOUND", message: "Adjustment not found" }, 404);
  }
  if (adj.status !== "proposed") {
    return c.json({ error: "CONFLICT", message: "Adjustment already processed" }, 409);
  }
  const isOwnFlatBenefiting = Boolean(
    auth.flatId &&
      ((adj.flatId === auth.flatId &&
        (adj.kind === "credit_adjustment" || adj.kind === "advance_refund")) ||
        (adj.kind === "advance_transfer" && adj.targetFlatId === auth.flatId)),
  );
  if (adj.proposedBy === auth.sub || isOwnFlatBenefiting) {
    const otherApprovers = await db
      .select({ id: societyMembers.id })
      .from(societyMembers)
      .where(
        and(
          eq(societyMembers.societyId, auth.societyId),
          sql`${societyMembers.role} IN ('chairman', 'treasurer')`,
          sql`${societyMembers.userId} != ${auth.sub}`,
        ),
      )
      .limit(1);
    if (otherApprovers.length > 0) {
      return c.json(
        {
          error: "FORBIDDEN",
          message: isOwnFlatBenefiting
            ? "Maker-checker rule: you cannot approve an adjustment benefiting your own flat."
            : "Maker-checker rule: another office bearer must approve.",
        },
        403,
      );
    }
  }

  if (await isPeriodClosed(db, auth.societyId, adj.openPeriod)) {
    return c.json({ error: "MONTH_CLOSED", message: `Open period ${adj.openPeriod} is now closed.` }, 409);
  }

  const [flat] = adj.flatId
    ? await db
        .select({
          id: flats.id,
          flatNo: flats.flatNo,
          advancePaise: flats.advancePaise,
          pendingDebitPaise: flats.pendingDebitPaise,
        })
        .from(flats)
        .where(eq(flats.id, adj.flatId))
        .limit(1)
    : [];

  let oldBalancePaise = 0;
  let newBalancePaise = 0;
  let targetFlatNo: string | null = null;
  let targetOldBalancePaise: number | undefined;
  let targetNewBalancePaise: number | undefined;
  let advanceDeltaPaise = 0;

  let targetFlatRow: { id: string; flatNo: string; advancePaise: number } | undefined;
  if (adj.kind === "advance_transfer") {
    if (!adj.targetFlatId || adj.targetFlatId === flat?.id) {
      return c.json({ error: "BAD_REQUEST", message: "Invalid target flat for advance transfer" }, 400);
    }
    const [tf] = await db
      .select({ id: flats.id, flatNo: flats.flatNo, advancePaise: flats.advancePaise })
      .from(flats)
      .where(and(eq(flats.societyId, auth.societyId), eq(flats.id, adj.targetFlatId), isNull(flats.deletedAt)))
      .limit(1);
    if (!tf) {
      return c.json({ error: "NOT_FOUND", message: "Target flat not found" }, 404);
    }
    targetFlatRow = tf;
    targetFlatNo = tf.flatNo;
  }

  let reversalTotalVerifiedPaise: number | null = null;
  if (flat) {
    if (
      (adj.kind === "advance_refund" || adj.kind === "advance_transfer") &&
      flat.advancePaise < adj.amountPaise
    ) {
      return c.json({ error: "CONFLICT", message: "Insufficient advance balance on flat" }, 409);
    }
    if (adj.kind === "reversal" && !adj.originalPaymentId) {
      return c.json(
        {
          error: "CONFLICT",
          message:
            "This reversal was proposed without an original payment. Reject it and re-propose selecting the original verified payment.",
        },
        409,
      );
    }
    if (adj.kind === "reversal") {
      const verifiedRows = adj.originalPaymentId
        ? await db
            .select({ amountPaise: payments.amountPaise })
            .from(payments)
            .where(
              and(
                eq(payments.societyId, auth.societyId),
                eq(payments.flatId, flat.id),
                eq(payments.id, adj.originalPaymentId),
                eq(payments.status, "verified"),
              ),
            )
        : await db
            .select({ amountPaise: payments.amountPaise })
            .from(payments)
            .leftJoin(bills, eq(payments.billId, bills.id))
            .where(
              and(
                eq(payments.societyId, auth.societyId),
                eq(payments.flatId, flat.id),
                eq(payments.status, "verified"),
                ...(adj.targetPeriod
                  ? [or(eq(bills.period, adj.targetPeriod), like(payments.verifiedAt, `${adj.targetPeriod}%`), like(payments.bankTxnDate, `${adj.targetPeriod}%`))]
                  : []),
              ),
            );
      const totalVerifiedPaise = verifiedRows.reduce((s, p) => s + p.amountPaise, 0);
      reversalTotalVerifiedPaise = totalVerifiedPaise;
      const approvedReversals = await db
        .select({ amountPaise: billingAdjustments.amountPaise })
        .from(billingAdjustments)
        .where(
          and(
            eq(billingAdjustments.societyId, auth.societyId),
            eq(billingAdjustments.flatId, flat.id),
            eq(billingAdjustments.kind, "reversal"),
            eq(billingAdjustments.status, "approved"),
            ...(adj.originalPaymentId
              ? [
                  or(
                    eq(billingAdjustments.originalPaymentId, adj.originalPaymentId),
                    isNull(billingAdjustments.originalPaymentId),
                  )!,
                ]
              : adj.targetPeriod
                ? [eq(billingAdjustments.targetPeriod, adj.targetPeriod)]
                : []),
          ),
        );
      const alreadyApprovedPaise = approvedReversals.reduce((s, r) => s + r.amountPaise, 0);
      if (alreadyApprovedPaise + adj.amountPaise > totalVerifiedPaise) {
        return c.json(
          { error: "CONFLICT", message: "Cumulative reversal amount exceeds verified payments." },
          409,
        );
      }
    }
  }

  const now = nowIso();
  const guard = db
    .select({ ok: sql<number>`CASE WHEN changes() = 0 THEN json(char(33)) ELSE 1 END` })
    .from(societies)
    .where(eq(societies.id, auth.societyId)) as unknown as BatchItem<"sqlite">;

  // Precompute all adjustment effects and execute atomically in ONE db.batch
  const adjBatch: BatchItem<"sqlite">[] = [
    db
      .update(billingAdjustments)
      .set({ status: "approved", approvedBy: auth.sub, approvedAt: now })
      .where(
        and(
          eq(billingAdjustments.societyId, auth.societyId),
          eq(billingAdjustments.id, id),
          eq(billingAdjustments.status, "proposed"),
        ),
      ),
    guard,
  ];

  // Atomic SQL cumulative reversal cap guard inside db.batch (blocks concurrent reversal approvals)
  if (flat && adj.kind === "reversal" && reversalTotalVerifiedPaise !== null) {
    const scopeSql = adj.originalPaymentId
      ? sql`AND (original_payment_id = ${adj.originalPaymentId} OR original_payment_id IS NULL)`
      : adj.targetPeriod
        ? sql`AND target_period = ${adj.targetPeriod}`
        : sql``;
    const revCapGuard = db
      .select({
        ok: sql<number>`CASE WHEN (SELECT COALESCE(SUM(amount_paise), 0) FROM billing_adjustments WHERE society_id = ${auth.societyId} AND flat_id = ${flat.id} AND kind = 'reversal' AND status = 'approved' ${scopeSql}) > ${reversalTotalVerifiedPaise} THEN json(char(33)) ELSE 1 END`,
      })
      .from(societies)
      .where(eq(societies.id, auth.societyId)) as unknown as BatchItem<"sqlite">;
    adjBatch.push(revCapGuard);
    // Canonical global cap: total approved reversals for the flat can never exceed
    // total verified payments for the flat, whatever scope each reversal used.
    const globalCapGuard = db
      .select({
        ok: sql<number>`CASE WHEN (SELECT COALESCE(SUM(amount_paise), 0) FROM billing_adjustments WHERE society_id = ${auth.societyId} AND flat_id = ${flat.id} AND kind = 'reversal' AND status = 'approved') > (SELECT COALESCE(SUM(amount_paise), 0) FROM payments WHERE society_id = ${auth.societyId} AND flat_id = ${flat.id} AND status = 'verified') THEN json(char(33)) ELSE 1 END`,
      })
      .from(societies)
      .where(eq(societies.id, auth.societyId)) as unknown as BatchItem<"sqlite">;
    adjBatch.push(globalCapGuard);
  }

  if (flat) {
    if (adj.kind === "advance_refund") {
      oldBalancePaise = flat.advancePaise;
      newBalancePaise = flat.advancePaise - adj.amountPaise;
      adjBatch.push(
        db
          .update(flats)
          .set({ advancePaise: sql`${flats.advancePaise} - ${adj.amountPaise}` })
          .where(
            and(
              eq(flats.societyId, auth.societyId),
              eq(flats.id, flat.id),
              sql`${flats.advancePaise} >= ${adj.amountPaise}`,
            ),
          ),
        guard,
      );
    } else if (adj.kind === "advance_transfer" && targetFlatRow) {
      oldBalancePaise = flat.advancePaise;
      newBalancePaise = flat.advancePaise - adj.amountPaise;
      adjBatch.push(
        db
          .update(flats)
          .set({ advancePaise: sql`${flats.advancePaise} - ${adj.amountPaise}` })
          .where(
            and(
              eq(flats.societyId, auth.societyId),
              eq(flats.id, flat.id),
              sql`${flats.advancePaise} >= ${adj.amountPaise}`,
            ),
          ),
        guard,
      );

      const [targetOpenBill] = await db
        .select()
        .from(bills)
        .where(
          and(
            eq(bills.societyId, auth.societyId),
            eq(bills.flatId, targetFlatRow.id),
            eq(bills.period, adj.openPeriod),
          ),
        )
        .limit(1);

      if (targetOpenBill && targetOpenBill.status !== "paid" && targetOpenBill.status !== "rolled_over") {
        const due = targetOpenBill.totalPaise + targetOpenBill.arrearsPaise + targetOpenBill.interestPaise;
        targetOldBalancePaise = Math.max(0, due - targetOpenBill.paidPaise);
        const applied = Math.min(adj.amountPaise, targetOldBalancePaise);
        targetNewBalancePaise = Math.max(0, targetOldBalancePaise - applied);
        adjBatch.push(
          db
            .update(bills)
            .set({
              paidPaise: sql`${bills.paidPaise} + ${applied}`,
              status: sql`CASE WHEN ${bills.paidPaise} + ${applied} >= ${due} THEN 'paid' ELSE 'part_paid' END`,
            })
            .where(
              and(
                eq(bills.id, targetOpenBill.id),
                eq(bills.paidPaise, targetOpenBill.paidPaise),
                sql`${bills.status} NOT IN ('paid', 'rolled_over')`,
              ),
            ),
          guard,
        );
        const leftover = adj.amountPaise - applied;
        if (leftover > 0) {
          advanceDeltaPaise = leftover;
          adjBatch.push(
            db
              .update(flats)
              .set({ advancePaise: sql`${flats.advancePaise} + ${leftover}` })
              .where(eq(flats.id, targetFlatRow.id)),
          );
        }
      } else {
        targetOldBalancePaise = targetFlatRow.advancePaise;
        targetNewBalancePaise = targetFlatRow.advancePaise + adj.amountPaise;
        advanceDeltaPaise = adj.amountPaise;
        adjBatch.push(
          db
            .update(flats)
            .set({ advancePaise: sql`${flats.advancePaise} + ${adj.amountPaise}` })
            .where(eq(flats.id, targetFlatRow.id)),
        );
      }
    } else if (adj.kind === "credit_adjustment") {
      const [openBill] = await db
        .select()
        .from(bills)
        .where(
          and(
            eq(bills.societyId, auth.societyId),
            eq(bills.flatId, flat.id),
            eq(bills.period, adj.openPeriod),
          ),
        )
        .limit(1);

      if (openBill && openBill.status !== "paid" && openBill.status !== "rolled_over") {
        const due = openBill.totalPaise + openBill.arrearsPaise + openBill.interestPaise;
        oldBalancePaise = Math.max(0, due - openBill.paidPaise);
        const applied = Math.min(adj.amountPaise, oldBalancePaise);
        newBalancePaise = Math.max(0, oldBalancePaise - applied);
        adjBatch.push(
          db
            .update(bills)
            .set({
              paidPaise: sql`${bills.paidPaise} + ${applied}`,
              status: sql`CASE WHEN ${bills.paidPaise} + ${applied} >= ${due} THEN 'paid' ELSE 'part_paid' END`,
            })
            .where(
              and(
                eq(bills.id, openBill.id),
                eq(bills.paidPaise, openBill.paidPaise),
                sql`${bills.status} NOT IN ('paid', 'rolled_over')`,
              ),
            ),
          guard,
        );
        const leftover = adj.amountPaise - applied;
        if (leftover > 0) {
          advanceDeltaPaise = leftover;
          adjBatch.push(
            db
              .update(flats)
              .set({ advancePaise: sql`${flats.advancePaise} + ${leftover}` })
              .where(eq(flats.id, flat.id)),
          );
        }
      } else {
        oldBalancePaise = flat.advancePaise;
        newBalancePaise = flat.advancePaise + adj.amountPaise;
        advanceDeltaPaise = adj.amountPaise;
        adjBatch.push(
          db
            .update(flats)
            .set({ advancePaise: sql`${flats.advancePaise} + ${adj.amountPaise}` })
            .where(eq(flats.id, flat.id)),
        );
      }
    } else if (adj.kind === "reversal") {
      const [openBill] = await db
        .select()
        .from(bills)
        .where(
          and(
            eq(bills.societyId, auth.societyId),
            eq(bills.flatId, flat.id),
            eq(bills.period, adj.openPeriod),
          ),
        )
        .limit(1);

      if (openBill && openBill.status !== "rolled_over") {
        const due = openBill.totalPaise + openBill.arrearsPaise + openBill.interestPaise;
        oldBalancePaise = Math.max(0, due - openBill.paidPaise);
        const nextDue = due + adj.amountPaise;
        newBalancePaise = Math.max(0, nextDue - openBill.paidPaise);
        adjBatch.push(
          db
            .update(bills)
            .set({
              arrearsPaise: sql`${bills.arrearsPaise} + ${adj.amountPaise}`,
              status: sql`CASE WHEN ${bills.paidPaise} >= ${bills.totalPaise} + ${bills.arrearsPaise} + ${adj.amountPaise} + ${bills.interestPaise} THEN 'paid' WHEN ${bills.paidPaise} > 0 THEN 'part_paid' ELSE 'issued' END`,
            })
            .where(and(eq(bills.id, openBill.id), sql`${bills.status} != 'rolled_over'`)),
          guard,
          db.insert(billItems).values({
            id: newId(),
            societyId: auth.societyId,
            billId: openBill.id,
            chargeHeadId: null,
            description: `Closed-Month Reversal (${adj.reason})`,
            amountPaise: adj.amountPaise,
          }),
        );
      } else {
        oldBalancePaise = flat.pendingDebitPaise;
        newBalancePaise = flat.pendingDebitPaise + adj.amountPaise;
        adjBatch.push(
          db
            .update(flats)
            .set({ pendingDebitPaise: sql`${flats.pendingDebitPaise} + ${adj.amountPaise}` })
            .where(eq(flats.id, flat.id)),
          // Marker: entered pending debit, not yet consumed by bill generation.
          // Snapshot counts it in arrears until generation stamps the period.
          db
            .update(billingAdjustments)
            .set({ pendingDebitAppliedPeriod: "pending" })
            .where(eq(billingAdjustments.id, id)),
        );
      }
    } else if (adj.kind === "debit_adjustment") {
      const [openBill] = await db
        .select()
        .from(bills)
        .where(
          and(
            eq(bills.societyId, auth.societyId),
            eq(bills.flatId, flat.id),
            eq(bills.period, adj.openPeriod),
          ),
        )
        .limit(1);
      if (openBill && openBill.status !== "rolled_over") {
        const due = openBill.totalPaise + openBill.arrearsPaise + openBill.interestPaise;
        oldBalancePaise = Math.max(0, due - openBill.paidPaise);
        newBalancePaise = Math.max(0, due + adj.amountPaise - openBill.paidPaise);
        adjBatch.push(
          db
            .update(bills)
            .set({
              totalPaise: sql`${bills.totalPaise} + ${adj.amountPaise}`,
              status: sql`CASE WHEN ${bills.paidPaise} >= ${bills.totalPaise} + ${adj.amountPaise} + ${bills.arrearsPaise} + ${bills.interestPaise} THEN 'paid' WHEN ${bills.paidPaise} > 0 THEN 'part_paid' ELSE 'issued' END`,
            })
            .where(and(eq(bills.id, openBill.id), sql`${bills.status} != 'rolled_over'`)),
          guard,
          db.insert(billItems).values({
            id: newId(),
            societyId: auth.societyId,
            billId: openBill.id,
            chargeHeadId: null,
            description: `Adjustment (${adj.reason})`,
            amountPaise: adj.amountPaise,
          }),
        );
      } else {
        oldBalancePaise = flat.pendingDebitPaise;
        newBalancePaise = flat.pendingDebitPaise + adj.amountPaise;
        adjBatch.push(
          db
            .update(flats)
            .set({ pendingDebitPaise: sql`${flats.pendingDebitPaise} + ${adj.amountPaise}` })
            .where(eq(flats.id, flat.id)),
          // Marker: entered pending debit, not yet consumed by bill generation.
          // Snapshot counts it in arrears until generation stamps the period.
          db
            .update(billingAdjustments)
            .set({ pendingDebitAppliedPeriod: "pending" })
            .where(eq(billingAdjustments.id, id)),
        );
      }
    }
  }

  if (advanceDeltaPaise > 0) {
    adjBatch.push(
      db
        .update(billingAdjustments)
        .set({ advanceDeltaPaise })
        .where(eq(billingAdjustments.id, id)),
    );
  }

  adjBatch.push(
    db.insert(auditLog).values({
      id: newId(),
      societyId: auth.societyId,
      userId: auth.sub,
      action: "billing.adjustment_approve",
      entity: "billing_adjustment",
      entityId: id,
      diffJson: JSON.stringify({
        actorRole: auth.role,
        flatNo: flat?.flatNo ?? null,
        ...(targetFlatNo ? { targetFlatNo } : {}),
        kind: adj.kind,
        paymentMode: adj.paymentMode,
        openPeriod: adj.openPeriod,
        targetPeriod: adj.targetPeriod,
        originalPaymentId: adj.originalPaymentId ?? null,
        amountPaise: adj.amountPaise,
        oldBalancePaise,
        newBalancePaise,
        ...(targetOldBalancePaise !== undefined ? { targetOldBalancePaise } : {}),
        ...(targetNewBalancePaise !== undefined ? { targetNewBalancePaise } : {}),
        reason: adj.reason,
      }),
      createdAt: now,
    }),
  );

  try {
    await db.batch(adjBatch as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
  } catch (err) {
    if ((err as Error).message.includes("malformed JSON")) {
      return c.json(
        { error: "CONFLICT", message: "Adjustment already processed or insufficient advance balance." },
        409,
      );
    }
    throw err;
  }

  return c.json({ ok: true, status: "approved" });
});
