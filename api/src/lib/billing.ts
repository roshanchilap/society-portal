import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import {
  billingAdjustments,
  bills,
  billItems,
  chargeHeads,
  flats,
  monthClosings,
  paymentAllocations,
  payments,
  slipCounters,
  societies,
  societyMembers,
  users,
} from "../db/schema";
import { writeAuditLog } from "./audit";
import { newId, nowIso } from "./ids";

export interface BankDetails {
  accountName: string;
  bankName: string;
  accountNo: string;
  ifsc: string;
}

export function parseBankDetails(settingsJson: string | null | undefined): BankDetails | null {
  try {
    const parsed = JSON.parse(settingsJson || "{}") as { bankDetails?: Partial<BankDetails> };
    const bd = parsed.bankDetails;
    if (!bd) return null;
    const out: BankDetails = {
      accountName: (bd.accountName || "").trim(),
      bankName: (bd.bankName || "").trim(),
      accountNo: (bd.accountNo || "").trim(),
      ifsc: (bd.ifsc || "").trim().toUpperCase(),
    };
    if (!out.accountName && !out.bankName && !out.accountNo && !out.ifsc) return null;
    return out;
  } catch {
    return null;
  }
}

export interface PenaltySettings {
  penaltyMode: "none" | "fixed_monthly" | "percent_monthly";
  lateFeePaise: number;
  interestPercent: number;
  dueMode: "end_of_month" | "fixed_day";
  graceDays: number;
  autoBillingEnabled: boolean;
}

export function getLastDayOfMonth(period: string): string {
  const [y, m] = period.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${period}-${String(lastDay).padStart(2, "0")}`;
}

export function getIstToday(): string {
  return new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

export async function isPeriodClosed(
  db: DrizzleD1Database,
  societyId: string,
  period: string,
): Promise<boolean> {
  const [closed] = await db
    .select({ id: monthClosings.id })
    .from(monthClosings)
    .where(
      and(
        eq(monthClosings.societyId, societyId),
        eq(monthClosings.period, period),
        eq(monthClosings.status, "approved"),
      ),
    )
    .limit(1);
  return Boolean(closed);
}

export function parseSocietySettings(settingsJson: string | null | undefined): PenaltySettings {
  try {
    const parsed = JSON.parse(settingsJson || "{}") as Partial<PenaltySettings>;
    return {
      penaltyMode:
        parsed.penaltyMode === "none" ||
        parsed.penaltyMode === "fixed_monthly" ||
        parsed.penaltyMode === "percent_monthly"
          ? parsed.penaltyMode
          : "fixed_monthly",
      lateFeePaise:
        typeof parsed.lateFeePaise === "number" && parsed.lateFeePaise >= 0
          ? Math.round(parsed.lateFeePaise)
          : 10000, // default ₹100
      interestPercent:
        typeof parsed.interestPercent === "number" && parsed.interestPercent >= 0
          ? parsed.interestPercent
          : 1.5,
      dueMode: parsed.dueMode === "fixed_day" ? "fixed_day" : "end_of_month",
      graceDays:
        typeof parsed.graceDays === "number" && parsed.graceDays >= 0
          ? Math.round(parsed.graceDays)
          : 10,
      autoBillingEnabled: Boolean(parsed.autoBillingEnabled),
    };
  } catch {
    return {
      penaltyMode: "fixed_monthly",
      lateFeePaise: 10000,
      interestPercent: 1.5,
      dueMode: "end_of_month",
      graceDays: 10,
      autoBillingEnabled: false,
    };
  }
}

export async function generateBillsForSociety(
  db: DrizzleD1Database,
  societyId: string,
  period: string,
  createdBy: string,
  dueDate?: string,
): Promise<{ generatedCount: number; reason?: string }> {
  const [society] = await db
    .select({ settingsJson: societies.settingsJson })
    .from(societies)
    .where(eq(societies.id, societyId))
    .limit(1);

  const settings = parseSocietySettings(society?.settingsJson);

  const heads = await db
    .select()
    .from(chargeHeads)
    .where(and(eq(chargeHeads.societyId, societyId), eq(chargeHeads.active, true)));

  if (heads.length === 0) {
    return { generatedCount: 0, reason: "NO_ACTIVE_CHARGE_HEADS" };
  }

  const societyFlats = await db
    .select()
    .from(flats)
    .where(and(eq(flats.societyId, societyId), isNull(flats.deletedAt)));

  const existingBills = await db
    .select({ flatId: bills.flatId })
    .from(bills)
    .where(and(eq(bills.societyId, societyId), eq(bills.period, period)));
  const alreadyBilled = new Set(existingBills.map((b) => b.flatId));

  // Fetch open prior bills to carry forward arrears + apply late penalty
  const openPriorBills = await db
    .select()
    .from(bills)
    .where(
      and(
        eq(bills.societyId, societyId),
        inArray(bills.status, ["issued", "part_paid", "overdue"]),
      ),
    );

  const priorByFlat = new Map<string, typeof openPriorBills>();
  for (const b of openPriorBills) {
    if (b.period >= period) continue;
    const list = priorByFlat.get(b.flatId) ?? [];
    list.push(b);
    priorByFlat.set(b.flatId, list);
  }

  const now = nowIso();
  const resolvedDueDate =
    dueDate ??
    (settings.dueMode === "end_of_month"
      ? getLastDayOfMonth(period)
      : `${period}-${String(Math.min(28, Math.max(1, settings.graceDays))).padStart(2, "0")}`);
  const statements: BatchItem<"sqlite">[] = [];
  let generatedCount = 0;

  for (const flat of societyFlats) {
    if (alreadyBilled.has(flat.id)) continue;

    let totalPaise = 0;
    const billId = newId();
    const itemsToInsert: Array<{
      id: string;
      societyId: string;
      billId: string;
      chargeHeadId: string | null;
      description: string;
      amountPaise: number;
    }> = [];

    for (const head of heads) {
      const amountPaise =
        head.basis === "per_sqft"
          ? head.defaultAmountPaise * Math.max(0, flat.areaSqft)
          : head.defaultAmountPaise;
      totalPaise += amountPaise;
      itemsToInsert.push({
        id: newId(),
        societyId,
        billId,
        chargeHeadId: head.id,
        description: head.name,
        amountPaise,
      });
    }

    // Carry forward arrears & compute late penalty (skip if prior overdue bill already penalized)
    const priorList = priorByFlat.get(flat.id) ?? [];
    let arrearsPaise = 0;
    let needsRolloverPenalty = false;
    for (const pb of priorList) {
      const rem = Math.max(
        0,
        pb.totalPaise + pb.arrearsPaise + pb.interestPaise - pb.paidPaise,
      );
      arrearsPaise += rem;
      if (rem > 0 && !pb.penaltyAppliedAt) {
        needsRolloverPenalty = true;
      }
    }

    const priorArrears = arrearsPaise;
    const pendingDebit = Math.max(0, Number(flat.pendingDebitPaise ?? 0));
    arrearsPaise = priorArrears + pendingDebit;

    let interestPaise = 0;
    if (priorArrears > 0 && needsRolloverPenalty) {
      if (settings.penaltyMode === "fixed_monthly") {
        interestPaise = settings.lateFeePaise;
      } else if (settings.penaltyMode === "percent_monthly") {
        interestPaise = Math.round(priorArrears * (settings.interestPercent / 100));
      }
    }

    if (priorArrears > 0) {
      itemsToInsert.push({
        id: newId(),
        societyId,
        billId,
        chargeHeadId: null,
        description: "Previous Arrears",
        amountPaise: priorArrears,
      });
    }
    if (pendingDebit > 0) {
      itemsToInsert.push({
        id: newId(),
        societyId,
        billId,
        chargeHeadId: null,
        description: "Pending Reversal / Debit",
        amountPaise: pendingDebit,
      });
    }
    if (interestPaise > 0) {
      itemsToInsert.push({
        id: newId(),
        societyId,
        billId,
        chargeHeadId: null,
        description: "Late Payment Penalty",
        amountPaise: interestPaise,
      });
    }

    const grandTotal = totalPaise + arrearsPaise + interestPaise;
    const advanceAvail = Math.max(0, Number(flat.advancePaise ?? 0));
    const advanceApplied = Math.min(advanceAvail, grandTotal);
    const initialStatus =
      grandTotal === 0 || advanceApplied >= grandTotal
        ? "paid"
        : advanceApplied > 0
          ? "part_paid"
          : "issued";

    statements.push(
      db.insert(bills).values({
        id: billId,
        societyId,
        flatId: flat.id,
        period,
        billNo: `${period}-${flat.flatNo}`,
        totalPaise,
        arrearsPaise,
        interestPaise,
        paidPaise: advanceApplied,
        advanceAppliedPaise: advanceApplied,
        dueDate: resolvedDueDate,
        status: initialStatus,
        createdBy,
        createdAt: now,
      }),
    );

    if (advanceApplied > 0 || pendingDebit > 0) {
      statements.push(
        db
          .update(flats)
          .set({
            // Decrement, never absolute-write: a concurrently approved adjustment
            // increment between read and batch must not be lost.
            advancePaise: sql`${flats.advancePaise} - ${advanceApplied}`,
            pendingDebitPaise: sql`${flats.pendingDebitPaise} - ${pendingDebit}`,
          })
          .where(eq(flats.id, flat.id)),
      );
    }
    if (pendingDebit > 0) {
      // Stamp consumed pending-debit adjustments so snapshots stop counting them
      // separately (the amount now lives in this bill's arrears).
      statements.push(
        db
          .update(billingAdjustments)
          .set({ pendingDebitAppliedPeriod: period })
          .where(
            and(
              eq(billingAdjustments.societyId, societyId),
              eq(billingAdjustments.flatId, flat.id),
              eq(billingAdjustments.status, "approved"),
              eq(billingAdjustments.pendingDebitAppliedPeriod, "pending"),
            ),
          ),
      );
    }

    if (itemsToInsert.length > 0) {
      statements.push(db.insert(billItems).values(itemsToInsert));
    }

    // Mark prior open bills as rolled_over so they are never double-counted
    for (const pb of priorList) {
      statements.push(
        db.update(bills).set({ status: "rolled_over" }).where(eq(bills.id, pb.id)),
      );
    }

    generatedCount++;
  }

  if (statements.length > 0) {
    await db.batch([statements[0], ...statements.slice(1)]);
  }

  return { generatedCount };
}

/**
 * Atomically issues a receipt number and allocates a verified payment
 * across the flat's open bills oldest-first, storing any leftover as advance_paise.
 */
const makeBatchGuard = (db: DrizzleD1Database, societyId: string) =>
  db
    .select({ ok: sql<number>`CASE WHEN changes() = 0 THEN json(char(33)) ELSE 1 END` })
    .from(societies)
    .where(eq(societies.id, societyId)) as unknown as BatchItem<"sqlite">;

export async function verifyAndAllocatePayment(
  db: DrizzleD1Database,
  opts: {
    societyId: string;
    paymentId: string;
    flatId: string;
    amountPaise: number;
    verifiedBy: string;
    note?: string | null;
    paymentMeta?: { method: string; utr: string | null; bankTxnDate?: string | null };
    skipPaymentClaim?: boolean;
    onContentionCheck?: () => Promise<void>;
    buildPreOps?: (ctx: { receiptNo: string; now: string }) => BatchItem<"sqlite">[];
    buildPostOps?: (ctx: {
      receiptNo: string;
      allocatedPaise: number;
      advanceAddedPaise: number;
      now: string;
    }) => BatchItem<"sqlite">[];
  },
): Promise<{ receiptNo: string; allocatedPaise: number; advanceAddedPaise: number }> {
  const year = new Date().getUTCFullYear();

  await db
    .insert(slipCounters)
    .values({ societyId: opts.societyId, year, lastSeq: 0 })
    .onConflictDoNothing();

  for (let attempt = 0; attempt < 2; attempt++) {
    const now = nowIso();
    const [counterRow] = await db
      .select({ lastSeq: slipCounters.lastSeq })
      .from(slipCounters)
      .where(and(eq(slipCounters.societyId, opts.societyId), eq(slipCounters.year, year)))
      .limit(1);
    const expectedSeq = counterRow?.lastSeq ?? 0;
    const receiptNo = `RCPT-${year}-${String(expectedSeq + 1).padStart(5, "0")}`;

    const closedRows = await db
      .select({ period: monthClosings.period })
      .from(monthClosings)
      .where(and(eq(monthClosings.societyId, opts.societyId), eq(monthClosings.status, "approved")));
    const closedPeriods = new Set(closedRows.map((r) => r.period));

    const openBills = (
      await db
        .select()
        .from(bills)
        .where(
          and(
            eq(bills.societyId, opts.societyId),
            eq(bills.flatId, opts.flatId),
            inArray(bills.status, ["issued", "part_paid", "overdue"]),
          ),
        )
        .orderBy(asc(bills.period))
    ).filter((b) => !closedPeriods.has(b.period));

    let remaining = opts.amountPaise;
    let allocatedPaise = 0;
    const ops: BatchItem<"sqlite">[] = [];
    const allocResults: Array<{ bill: (typeof openBills)[number]; alloc: number }> = [];

    for (const bill of openBills) {
      if (remaining <= 0) break;
      const dueTotal = bill.totalPaise + bill.arrearsPaise + bill.interestPaise;
      const unpaid = Math.max(0, dueTotal - bill.paidPaise);
      if (unpaid <= 0) continue;

      const alloc = Math.min(remaining, unpaid);
      allocResults.push({ bill, alloc });
      remaining -= alloc;
      allocatedPaise += alloc;
    }

    // Build frozen receipt snapshot at issue time
    const [[socInfo], [flatInfo], ownerRows, payMetaRows] = await Promise.all([
      db
        .select({
          name: societies.name,
          address: societies.address,
          city: societies.city,
          registrationNo: societies.registrationNo,
        })
        .from(societies)
        .where(eq(societies.id, opts.societyId))
        .limit(1),
      db.select({ flatNo: flats.flatNo }).from(flats).where(eq(flats.id, opts.flatId)).limit(1),
      db
        .select({ name: users.name, role: societyMembers.role })
        .from(societyMembers)
        .innerJoin(users, eq(societyMembers.userId, users.id))
        .where(
          and(
            eq(societyMembers.societyId, opts.societyId),
            eq(societyMembers.flatId, opts.flatId),
            sql`${societyMembers.role} != 'tenant'`,
          ),
        ),
      opts.paymentMeta
        ? Promise.resolve([opts.paymentMeta])
        : db
            .select({ method: payments.method, utr: payments.utr, bankTxnDate: payments.bankTxnDate })
            .from(payments)
            .where(eq(payments.id, opts.paymentId))
            .limit(1),
    ]);

    const ownerRow = ownerRows.find((m) => m.role === "owner") ?? ownerRows[0];
    const resolvedPayMeta = payMetaRows[0];

    const firstAlloc = allocResults[0];
    let snapBillTotalPaise = opts.amountPaise;
    let snapBillPaidPaise = opts.amountPaise;
    let snapAdvanceAppliedPaise = 0;
    let snapPenaltyPaise = 0;
    let snapBalanceRemainingPaise = 0;
    let snapPeriod: string | null = null;
    const snapItems: Array<{ description: string; amountPaise: number }> = [];

    if (firstAlloc) {
      const sortedAllocs = [...allocResults].sort((a, b) =>
        a.bill.period.localeCompare(b.bill.period),
      );
      snapPeriod =
        sortedAllocs.length === 1
          ? sortedAllocs[0].bill.period
          : sortedAllocs.map((a) => a.bill.period).join(", ");

      // Avoid double-counting prior unpaid arrears carried forward into subsequent allocated bills
      let priorUnpaidBefore = 0;
      snapBillTotalPaise = 0;
      snapBillPaidPaise = 0;
      snapAdvanceAppliedPaise = 0;
      snapPenaltyPaise = 0;
      const arrearsOverlapByBill = new Map<string, number>();
      for (const a of sortedAllocs) {
        const b = a.bill;
        const overlap = Math.min(b.arrearsPaise, priorUnpaidBefore);
        arrearsOverlapByBill.set(b.id, overlap);
        const nonOverlappingArrears = Math.max(0, b.arrearsPaise - overlap);
        snapBillTotalPaise += b.totalPaise + nonOverlappingArrears + b.interestPaise;
        snapBillPaidPaise += b.paidPaise + a.alloc;
        snapAdvanceAppliedPaise += b.advanceAppliedPaise;
        snapPenaltyPaise += b.interestPaise;
        priorUnpaidBefore += Math.max(0, b.totalPaise + b.arrearsPaise + b.interestPaise - b.paidPaise - overlap);
      }
      snapBalanceRemainingPaise = Math.max(0, snapBillTotalPaise - snapBillPaidPaise);

      for (const a of sortedAllocs) {
        const bItems = await db
          .select({
            description: sql<string>`COALESCE(${chargeHeads.name}, ${billItems.description})`,
            amountPaise: billItems.amountPaise,
          })
          .from(billItems)
          .leftJoin(chargeHeads, eq(billItems.chargeHeadId, chargeHeads.id))
          .where(and(eq(billItems.societyId, opts.societyId), eq(billItems.billId, a.bill.id)));
        let remainingOverlap = arrearsOverlapByBill.get(a.bill.id) ?? 0;
        for (const it of bItems) {
          // Arrears-like items on a later bill re-list prior bills already itemized
          // above; reduce them by the overlap so items sum to the receipt total.
          let amountPaise = it.amountPaise;
          const isArrearsLike =
            it.description === "Previous Arrears" ||
            it.description === "Pending Reversal / Debit" ||
            it.description.startsWith("Closed-Month Reversal");
          if (isArrearsLike && remainingOverlap > 0) {
            const cut = Math.min(amountPaise, remainingOverlap);
            amountPaise -= cut;
            remainingOverlap -= cut;
            if (amountPaise === 0) continue;
          }
          snapItems.push({
            description: sortedAllocs.length > 1 ? `[${a.bill.period}] ${it.description}` : it.description,
            amountPaise,
          });
        }
      }
    }

    const receiptSnapshotJson = JSON.stringify({
      receiptNo,
      amountPaise: opts.amountPaise,
      billTotalPaise: snapBillTotalPaise,
      billPaidPaise: snapBillPaidPaise,
      advanceAppliedPaise: snapAdvanceAppliedPaise,
      penaltyPaise: snapPenaltyPaise,
      balanceRemainingPaise: snapBalanceRemainingPaise,
      method: resolvedPayMeta?.method ?? "upi",
      utr: resolvedPayMeta?.utr ?? null,
      date: resolvedPayMeta?.bankTxnDate || now,
      flatNo: flatInfo?.flatNo ?? "",
      ownerName: ownerRow?.name || "Resident",
      period: snapPeriod,
      items: snapItems,
      society: socInfo ?? { name: "", address: "", city: "", registrationNo: null },
    });

    if (opts.buildPreOps) {
      ops.push(...opts.buildPreOps({ receiptNo, now }));
    }

    if (!opts.skipPaymentClaim) {
      ops.push(
        db
          .update(payments)
          .set({
            status: "verified",
            verifiedBy: opts.verifiedBy,
            verifiedAt: now,
            receiptNo,
            receiptSnapshotJson,
            ...(opts.paymentMeta?.bankTxnDate ? { bankTxnDate: opts.paymentMeta.bankTxnDate } : {}),
            ...(opts.note !== undefined ? { note: opts.note } : {}),
          })
          .where(and(eq(payments.id, opts.paymentId), eq(payments.status, "submitted"))),
        makeBatchGuard(db, opts.societyId),
      );
    } else {
      ops.push(
        db
          .update(payments)
          .set({ receiptSnapshotJson })
          .where(eq(payments.id, opts.paymentId)),
      );
    }

    ops.push(
      db
        .update(slipCounters)
        .set({ lastSeq: sql`${slipCounters.lastSeq} + 1` })
        .where(
          and(
            eq(slipCounters.societyId, opts.societyId),
            eq(slipCounters.year, year),
            eq(slipCounters.lastSeq, expectedSeq),
          ),
        ),
      makeBatchGuard(db, opts.societyId),
    );

    for (const { bill, alloc } of allocResults) {
      const dueTotal = bill.totalPaise + bill.arrearsPaise + bill.interestPaise;
      ops.push(
        db
          .update(bills)
          .set({
            paidPaise: sql`${bills.paidPaise} + ${alloc}`,
            status: sql`CASE WHEN ${bills.paidPaise} + ${alloc} >= ${dueTotal} THEN 'paid' ELSE 'part_paid' END`,
          })
          .where(
            and(
              eq(bills.id, bill.id),
              eq(bills.paidPaise, bill.paidPaise),
              sql`${bills.paidPaise} + ${alloc} <= ${dueTotal}`,
            ),
          ),
        makeBatchGuard(db, opts.societyId),
        db.insert(paymentAllocations).values({
          id: newId(),
          societyId: opts.societyId,
          paymentId: opts.paymentId,
          billId: bill.id,
          amountPaise: alloc,
        }),
      );
    }

    if (remaining > 0) {
      ops.push(
        db
          .update(flats)
          .set({ advancePaise: sql`${flats.advancePaise} + ${remaining}` })
          .where(eq(flats.id, opts.flatId)),
      );
    }

    if (opts.buildPostOps) {
      ops.push(...opts.buildPostOps({ receiptNo, allocatedPaise, advanceAddedPaise: remaining, now }));
    }

    try {
      await db.batch(ops as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
      return { receiptNo, allocatedPaise, advanceAddedPaise: remaining };
    } catch (err) {
      const msg = (err as Error).message || "";
      const isContention = msg.includes("malformed JSON");
      if (!isContention) {
        throw err;
      }
      if (!opts.skipPaymentClaim) {
        const [pCheck] = await db
          .select({ status: payments.status })
          .from(payments)
          .where(eq(payments.id, opts.paymentId))
          .limit(1);
        if (!pCheck || pCheck.status !== "submitted") {
          throw Object.assign(new Error("Payment already processed"), { status: 409 });
        }
      }
      if (opts.onContentionCheck) {
        await opts.onContentionCheck();
      }
      if (attempt === 1) {
        throw Object.assign(new Error("Concurrent update conflict, please retry"), { status: 409 });
      }
    }
  }

  throw Object.assign(new Error("Concurrent update conflict"), { status: 409 });
}

/**
 * Idempotently applies post-due-date penalty once per unpaid/part-paid bill.
 * Skips bills with 0 balance, bills already penalized (penaltyAppliedAt IS NOT NULL),
 * and bills in approved closed months.
 */
export async function applyOverduePenaltiesForSociety(
  db: DrizzleD1Database,
  societyId: string,
  asOfDate: string,
  actorUserId: string,
  actorRole = "system",
): Promise<{ penalizedCount: number }> {
  const [society] = await db
    .select({ settingsJson: societies.settingsJson })
    .from(societies)
    .where(eq(societies.id, societyId))
    .limit(1);

  const settings = parseSocietySettings(society?.settingsJson);
  if (settings.penaltyMode === "none") {
    return { penalizedCount: 0 };
  }

  const closedRows = await db
    .select({ period: monthClosings.period })
    .from(monthClosings)
    .where(and(eq(monthClosings.societyId, societyId), eq(monthClosings.status, "approved")));
  const closedPeriods = new Set(closedRows.map((r) => r.period));

  const candidateBills = await db
    .select({
      id: bills.id,
      flatId: bills.flatId,
      flatNo: flats.flatNo,
      period: bills.period,
      totalPaise: bills.totalPaise,
      arrearsPaise: bills.arrearsPaise,
      interestPaise: bills.interestPaise,
      paidPaise: bills.paidPaise,
      dueDate: bills.dueDate,
      status: bills.status,
    })
    .from(bills)
    .innerJoin(flats, eq(bills.flatId, flats.id))
    .where(
      and(
        eq(bills.societyId, societyId),
        inArray(bills.status, ["issued", "part_paid", "overdue"]),
        lt(bills.dueDate, asOfDate),
        isNull(bills.penaltyAppliedAt),
      ),
    );

  const now = nowIso();
  let penalizedCount = 0;

  for (const bill of candidateBills) {
    if (closedPeriods.has(bill.period)) continue;

    const oldBalance = Math.max(
      0,
      bill.totalPaise + bill.arrearsPaise + bill.interestPaise - bill.paidPaise,
    );
    if (oldBalance <= 0) {
      await db
        .update(bills)
        .set({ penaltyAppliedAt: now, status: "paid" })
        .where(eq(bills.id, bill.id));
      continue;
    }

    const penalty =
      settings.penaltyMode === "fixed_monthly"
        ? settings.lateFeePaise
        : Math.round(oldBalance * (settings.interestPercent / 100));

    if (penalty <= 0) continue;

    const newInterest = bill.interestPaise + penalty;
    try {
      await db.batch([
        db
          .update(bills)
          .set({
            interestPaise: newInterest,
            status: "overdue",
            penaltyAppliedAt: now,
          })
          .where(and(eq(bills.id, bill.id), isNull(bills.penaltyAppliedAt))),
        makeBatchGuard(db, societyId),
        db.insert(billItems).values({
          id: newId(),
          societyId,
          billId: bill.id,
          chargeHeadId: null,
          description: "Late Payment Penalty",
          amountPaise: penalty,
        }),
      ]);
    } catch (err) {
      if ((err as Error).message.includes("malformed JSON")) continue;
      throw err;
    }

    await writeAuditLog(db, {
      societyId,
      userId: actorUserId,
      action: "billing.penalty_auto",
      entity: "bill",
      entityId: bill.id,
      diff: {
        actorRole,
        flatNo: bill.flatNo,
        period: bill.period,
        amountPaise: penalty,
        oldBalancePaise: oldBalance,
        newBalancePaise: oldBalance + penalty,
        reason: `Auto penalty after due date (${bill.dueDate})`,
      },
    });
    penalizedCount++;
  }

  return { penalizedCount };
}
