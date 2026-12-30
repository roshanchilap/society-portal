import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import { Hono } from "hono";
import {
  bankImports,
  bankTransactions,
  bills,
  flats,
  payerMappings,
  payments,
  societies,
  societyMembers,
  users,
} from "../db/schema";
import { writeAuditLog } from "../lib/audit";
import { isPeriodClosed, verifyAndAllocatePayment } from "../lib/billing";
import { newId, nowIso } from "../lib/ids";
import { requireAuth, requireRole } from "../middleware/auth";
import type { AppVariables, Env } from "../types";

export const reconciliationRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

// Strictly Treasurer and Chairman only
reconciliationRoutes.use("*", requireAuth, requireRole("chairman", "treasurer"));

const MAX_IMPORT_ROWS = 5000;

export interface ParsedBankRowInput {
  txnDate: string;
  amountPaise: number;
  direction: "credit" | "debit";
  narration: string;
  utr?: string | null;
  payerKey?: string | null;
  lineHash: string;
}

function inferMethodFromNarration(narration: string): "upi" | "bank" | "cash" {
  const n = narration.toUpperCase();
  if (n.includes("UPI")) return "upi";
  if (n.includes("CASH") || n.includes("BY CASH")) return "cash";
  return "bank";
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function hasOtherApprover(
  db: DrizzleD1Database,
  societyId: string,
  userId: string,
): Promise<boolean> {
  const others = await db
    .select({ id: societyMembers.id })
    .from(societyMembers)
    .where(
      and(
        eq(societyMembers.societyId, societyId),
        sql`${societyMembers.role} IN ('chairman', 'secretary', 'treasurer')`,
        sql`${societyMembers.userId} != ${userId}`,
      ),
    )
    .limit(1);
  return others.length > 0;
}

async function upsertPayerMapping(
  db: DrizzleD1Database,
  societyId: string,
  payerKey: string | null | undefined,
  flatId: string,
) {
  const norm = payerKey?.trim().toLowerCase();
  if (!norm) return;
  const now = nowIso();
  await db
    .insert(payerMappings)
    .values({
      id: newId(),
      societyId,
      payerKey: norm,
      flatId,
      confirmedCount: 1,
      lastSeenAt: now,
    })
    .onConflictDoUpdate({
      target: [payerMappings.societyId, payerMappings.payerKey],
      set: {
        flatId,
        confirmedCount: sql`${payerMappings.confirmedCount} + 1`,
        lastSeenAt: now,
      },
    });
}

async function approveSingleTransaction(
  db: DrizzleD1Database,
  opts: {
    societyId: string;
    actorUserId: string;
    actorFlatId: string | null;
    txn: typeof bankTransactions.$inferSelect;
    flatId: string;
  },
): Promise<{ paymentId: string; receiptNo: string }> {
  const { societyId, actorUserId, actorFlatId, txn, flatId } = opts;

  if (txn.direction !== "credit") {
    throw Object.assign(new Error("Only credit transactions can be approved"), { status: 400 });
  }
  if (txn.matchStatus === "matched") {
    throw Object.assign(new Error("Transaction already matched"), { status: 409 });
  }

  const [flat] = await db
    .select({ id: flats.id })
    .from(flats)
    .where(and(eq(flats.societyId, societyId), eq(flats.id, flatId), isNull(flats.deletedAt)))
    .limit(1);
  if (!flat) {
    throw Object.assign(new Error("Target flat not found"), { status: 404 });
  }

  const otherApproverExists = await hasOtherApprover(db, societyId, actorUserId);

  // Check if there is a linked submitted payment
  let submittedPayment: typeof payments.$inferSelect | null = null;
  if (txn.suggestedPaymentId && txn.suggestedFlatId === flatId) {
    const [p] = await db
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.societyId, societyId),
          eq(payments.id, txn.suggestedPaymentId),
          eq(payments.status, "submitted"),
        ),
      )
      .limit(1);
    if (p) submittedPayment = p;
  }

  // Self-verification block (own flat only — office bearers may enter & verify for other flats)
  const isOwnFlat = Boolean(actorFlatId && flatId === actorFlatId);
  if (otherApproverExists && isOwnFlat) {
    throw Object.assign(
      new Error("Self-verification blocked: ask another office bearer to verify your own flat's payment."),
      { status: 403 },
    );
  }

  // Closed-month lock check
  const txnPeriod = txn.txnDate.slice(0, 7);
  if (/^\d{4}-\d{2}$/.test(txnPeriod) && (await isPeriodClosed(db, societyId, txnPeriod))) {
    throw Object.assign(
      new Error(`Month ${txnPeriod} is closed. Book a reversal/adjustment in an open month.`),
      { status: 409 },
    );
  }

  // Duplicate UTR check against already-verified payments
  const cleanUtr = txn.utr?.trim() || null;
  if (cleanUtr) {
    const [dupVerified] = await db
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(
          eq(payments.societyId, societyId),
          sql`lower(${payments.utr}) = ${cleanUtr.toLowerCase()}`,
          eq(payments.status, "verified"),
        ),
      )
      .limit(1);
    if (dupVerified) {
      throw Object.assign(
        new Error(`Duplicate UTR: ${cleanUtr} is already verified on another payment.`),
        { status: 409 },
      );
    }
  }

  let paymentId: string;
  if (submittedPayment) {
    if (submittedPayment.amountPaise !== txn.amountPaise) {
      throw Object.assign(
        new Error("Submitted payment amount does not match bank transaction amount."),
        { status: 409 },
      );
    }
    paymentId = submittedPayment.id;
  } else {
    paymentId = newId();
    await db.insert(payments).values({
      id: paymentId,
      societyId,
      flatId,
      billId: null,
      amountPaise: txn.amountPaise,
      method: inferMethodFromNarration(txn.narration),
      utr: cleanUtr,
      status: "submitted",
      submittedBy: actorUserId,
      note: `Bank statement match (${txn.txnDate})`,
      createdAt: nowIso(),
    });
  }

  const { receiptNo, allocatedPaise, advanceAddedPaise } = await verifyAndAllocatePayment(db, {
    societyId,
    paymentId,
    flatId,
    amountPaise: submittedPayment ? submittedPayment.amountPaise : txn.amountPaise,
    verifiedBy: actorUserId,
  });

  const now = nowIso();
  await db
    .update(bankTransactions)
    .set({
      matchStatus: "matched",
      matchedFlatId: flatId,
      matchedPaymentId: paymentId,
      matchedBy: actorUserId,
      matchedAt: now,
    })
    .where(eq(bankTransactions.id, txn.id));

  await db
    .update(bankImports)
    .set({ rowsMatched: sql`${bankImports.rowsMatched} + 1` })
    .where(eq(bankImports.id, txn.importId));

  await upsertPayerMapping(db, societyId, txn.payerKey, flatId);

  await writeAuditLog(db, {
    societyId,
    userId: actorUserId,
    action: "reconciliation.approve",
    entity: "bank_transaction",
    entityId: txn.id,
    diff: {
      flatId,
      paymentId,
      receiptNo,
      amountPaise: txn.amountPaise,
      allocatedPaise,
      advanceAddedPaise,
    },
  });

  await db
    .update(bankImports)
    .set({ rowsMatched: sql`${bankImports.rowsMatched} + 1` })
    .where(and(eq(bankImports.societyId, societyId), eq(bankImports.id, txn.importId)));

  return { paymentId, receiptNo };
}

reconciliationRoutes.get("/mapping", async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const [soc] = await db
    .select({ settingsJson: societies.settingsJson })
    .from(societies)
    .where(eq(societies.id, auth.societyId))
    .limit(1);
  let mapping: Record<string, string> | null = null;
  try {
    const parsed = JSON.parse(soc?.settingsJson || "{}") as {
      csvColumnMapping?: Record<string, string>;
    };
    mapping = parsed.csvColumnMapping ?? null;
  } catch {
    mapping = null;
  }
  return c.json({ mapping });
});

reconciliationRoutes.put("/mapping", async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{ mapping?: Record<string, string> }>();
  if (!body.mapping || typeof body.mapping !== "object") {
    return c.json({ error: "BAD_REQUEST", message: "mapping object required" }, 400);
  }
  const db = drizzle(c.env.DB);
  const [soc] = await db
    .select({ settingsJson: societies.settingsJson })
    .from(societies)
    .where(eq(societies.id, auth.societyId))
    .limit(1);
  let current: Record<string, unknown> = {};
  try {
    current = JSON.parse(soc?.settingsJson || "{}") as Record<string, unknown>;
  } catch {
    current = {};
  }
  current.csvColumnMapping = body.mapping;
  await db
    .update(societies)
    .set({ settingsJson: JSON.stringify(current) })
    .where(eq(societies.id, auth.societyId));
  return c.json({ ok: true, mapping: body.mapping });
});

reconciliationRoutes.post("/preview", async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{ rows?: ParsedBankRowInput[] }>();
  const rows = body.rows ?? [];
  if (!Array.isArray(rows) || rows.length === 0) {
    return c.json({ error: "BAD_REQUEST", message: "No parsed rows provided" }, 400);
  }
  if (rows.length > MAX_IMPORT_ROWS) {
    return c.json(
      { error: "PAYLOAD_TOO_LARGE", message: `Maximum ${MAX_IMPORT_ROWS} rows per upload` },
      413,
    );
  }

  const db = drizzle(c.env.DB);
  const hashes = rows.map((r) => r.lineHash).filter(Boolean);
  const existingSet = new Set<string>();
  for (let i = 0; i < hashes.length; i += 40) {
    const found = await db
      .select({ lineHash: bankTransactions.lineHash })
      .from(bankTransactions)
      .where(
        and(
          eq(bankTransactions.societyId, auth.societyId),
          inArray(bankTransactions.lineHash, hashes.slice(i, i + 40)),
        ),
      );
    for (const f of found) existingSet.add(f.lineHash);
  }

  let rowsNew = 0;
  let rowsDuplicate = 0;
  let totalCreditPaise = 0;
  let periodFrom = "";
  let periodTo = "";

  for (const r of rows) {
    if (!periodFrom || r.txnDate < periodFrom) periodFrom = r.txnDate;
    if (!periodTo || r.txnDate > periodTo) periodTo = r.txnDate;
    if (existingSet.has(r.lineHash)) {
      rowsDuplicate++;
    } else {
      rowsNew++;
      if (r.direction === "credit") totalCreditPaise += Number(r.amountPaise || 0);
    }
  }

  return c.json({
    rowsTotal: rows.length,
    rowsNew,
    rowsDuplicate,
    totalCreditPaise,
    periodFrom,
    periodTo,
  });
});

reconciliationRoutes.post("/import", async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    fileName?: string;
    rows?: ParsedBankRowInput[];
  }>();

  const rows = body.rows ?? [];
  if (!Array.isArray(rows) || rows.length === 0) {
    return c.json({ error: "BAD_REQUEST", message: "No parsed rows provided" }, 400);
  }
  if (rows.length > MAX_IMPORT_ROWS) {
    return c.json(
      { error: "PAYLOAD_TOO_LARGE", message: `Maximum ${MAX_IMPORT_ROWS} rows per upload` },
      413,
    );
  }

  for (const r of rows) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.txnDate) || !Number.isFinite(r.amountPaise) || r.amountPaise <= 0) {
      return c.json(
        { error: "BAD_REQUEST", message: "All rows must have valid YYYY-MM-DD dates and positive amounts" },
        400,
      );
    }
  }

  const db = drizzle(c.env.DB);
  const hashes = rows.map((r) => r.lineHash).filter(Boolean);
  const existingSet = new Set<string>();
  for (let i = 0; i < hashes.length; i += 40) {
    const found = await db
      .select({ lineHash: bankTransactions.lineHash })
      .from(bankTransactions)
      .where(
        and(
          eq(bankTransactions.societyId, auth.societyId),
          inArray(bankTransactions.lineHash, hashes.slice(i, i + 40)),
        ),
      );
    for (const f of found) existingSet.add(f.lineHash);
  }

  const newRows = rows.filter((r) => !existingSet.has(r.lineHash));
  const importId = newId();
  const now = nowIso();
  const dates = rows.map((r) => r.txnDate).sort();

  await db.insert(bankImports).values({
    id: importId,
    societyId: auth.societyId,
    uploadedBy: auth.sub,
    fileName: (body.fileName || "statement.csv").slice(0, 120),
    periodFrom: dates[0] || now.slice(0, 10),
    periodTo: dates[dates.length - 1] || now.slice(0, 10),
    rowsTotal: rows.length,
    rowsNew: newRows.length,
    rowsDuplicate: rows.length - newRows.length,
    rowsMatched: 0,
    status: "applied",
    createdAt: now,
  });

  if (newRows.length > 0) {
    // Load context for matching engine
    const [societyFlats, openBills, submittedPayments, mappings, memberNames] = await Promise.all([
      db
        .select({ id: flats.id, flatNo: flats.flatNo, advancePaise: flats.advancePaise })
        .from(flats)
        .where(and(eq(flats.societyId, auth.societyId), isNull(flats.deletedAt))),
      db
        .select({
          flatId: bills.flatId,
          totalPaise: bills.totalPaise,
          arrearsPaise: bills.arrearsPaise,
          interestPaise: bills.interestPaise,
          paidPaise: bills.paidPaise,
        })
        .from(bills)
        .where(
          and(
            eq(bills.societyId, auth.societyId),
            inArray(bills.status, ["issued", "part_paid", "overdue"]),
          ),
        ),
      db
        .select({
          id: payments.id,
          flatId: payments.flatId,
          amountPaise: payments.amountPaise,
          utr: payments.utr,
        })
        .from(payments)
        .where(and(eq(payments.societyId, auth.societyId), eq(payments.status, "submitted"))),
      db.select().from(payerMappings).where(eq(payerMappings.societyId, auth.societyId)),
      db
        .select({ flatId: societyMembers.flatId, name: users.name })
        .from(societyMembers)
        .innerJoin(users, eq(societyMembers.userId, users.id))
        .where(and(eq(societyMembers.societyId, auth.societyId), isNull(societyMembers.validTo))),
    ]);

    const outstandingByFlat = new Map<string, number>();
    for (const b of openBills) {
      const due = Math.max(0, b.totalPaise + b.arrearsPaise + b.interestPaise - b.paidPaise);
      outstandingByFlat.set(b.flatId, (outstandingByFlat.get(b.flatId) ?? 0) + due);
    }

    const submittedByUtr = new Map<string, (typeof submittedPayments)[number]>();
    const submittedByFlat = new Map<string, Array<(typeof submittedPayments)[number]>>();
    for (const p of submittedPayments) {
      if (p.utr) submittedByUtr.set(p.utr.trim().toLowerCase(), p);
      const list = submittedByFlat.get(p.flatId) ?? [];
      list.push(p);
      submittedByFlat.set(p.flatId, list);
    }

    const mappingByPayer = new Map(mappings.map((m) => [m.payerKey.toLowerCase(), m.flatId]));

    const toInsert = newRows.map((r) => {
      if (r.direction === "debit") {
        return {
          id: newId(),
          societyId: auth.societyId,
          importId,
          txnDate: r.txnDate,
          amountPaise: r.amountPaise,
          direction: "debit",
          narration: r.narration.slice(0, 500),
          utr: r.utr?.trim() || null,
          payerKey: r.payerKey?.trim().toLowerCase() || null,
          lineHash: r.lineHash,
          matchStatus: "ignored",
          matchConfidence: "none",
          suggestedFlatId: null,
          suggestedPaymentId: null,
          candidateFlatsJson: null,
          ignoreReason: "debit_txn",
          createdAt: now,
        };
      }

      const normUtr = r.utr?.trim().toLowerCase() || "";
      const normPayer = r.payerKey?.trim().toLowerCase() || "";
      let matchStatus = "unmatched";
      let matchConfidence = "none";
      let suggestedFlatId: string | null = null;
      let suggestedPaymentId: string | null = null;
      let candidateFlatsJson: string | null = null;

      // 1. EXACT: UTR matches a submitted payment in same society & amount matches
      const utrMatch = normUtr ? submittedByUtr.get(normUtr) : undefined;
      if (utrMatch && utrMatch.amountPaise === r.amountPaise) {
        matchStatus = "suggested";
        matchConfidence = "exact";
        suggestedFlatId = utrMatch.flatId;
        suggestedPaymentId = utrMatch.id;
      } else if (normPayer && mappingByPayer.has(normPayer)) {
        // 2. HIGH: learned payer_key mapping
        const mappedFlatId = mappingByPayer.get(normPayer)!;
        const flatOut = outstandingByFlat.get(mappedFlatId) ?? 0;
        const subForFlat = submittedByFlat.get(mappedFlatId) ?? [];
        const matchingSub = subForFlat.find((p) => p.amountPaise === r.amountPaise);
        if (matchingSub || r.amountPaise <= flatOut + 500000) {
          matchStatus = "suggested";
          matchConfidence = "high";
          suggestedFlatId = mappedFlatId;
          suggestedPaymentId = matchingSub?.id ?? null;
        }
      }

      // 3. MEDIUM: narration contains flat_no (word boundary) or member name + amount matches
      if (matchConfidence === "none") {
        const upperNarr = r.narration.toUpperCase();
        const lowerNarr = r.narration.toLowerCase();
        const candidates = new Set<string>();

        for (const f of societyFlats) {
          const flatRe = new RegExp(`\\b${escapeRegex(f.flatNo.toUpperCase())}\\b`);
          const flatOut = outstandingByFlat.get(f.id) ?? 0;
          const subMatch = (submittedByFlat.get(f.id) ?? []).some(
            (p) => p.amountPaise === r.amountPaise,
          );
          const amountFits = subMatch || (flatOut > 0 && r.amountPaise === flatOut);

          if (flatRe.test(upperNarr) && amountFits) {
            candidates.add(f.id);
          }
        }

        for (const m of memberNames) {
          if (!m.flatId) continue;
          const cleanName = m.name.trim().toLowerCase();
          if (cleanName.length < 4) continue;
          const flatOut = outstandingByFlat.get(m.flatId) ?? 0;
          const subMatch = (submittedByFlat.get(m.flatId) ?? []).some(
            (p) => p.amountPaise === r.amountPaise,
          );
          const amountFits = subMatch || (flatOut > 0 && r.amountPaise === flatOut);

          if (lowerNarr.includes(cleanName) && amountFits) {
            candidates.add(m.flatId);
          }
        }

        if (candidates.size === 1) {
          const onlyFlatId = Array.from(candidates)[0];
          const subMatch = (submittedByFlat.get(onlyFlatId) ?? []).find(
            (p) => p.amountPaise === r.amountPaise,
          );
          matchStatus = "suggested";
          matchConfidence = "medium";
          suggestedFlatId = onlyFlatId;
          suggestedPaymentId = subMatch?.id ?? null;
        } else if (candidates.size > 1) {
          candidateFlatsJson = JSON.stringify(Array.from(candidates));
        }
      }

      return {
        id: newId(),
        societyId: auth.societyId,
        importId,
        txnDate: r.txnDate,
        amountPaise: r.amountPaise,
        direction: "credit",
        narration: r.narration.slice(0, 500),
        utr: r.utr?.trim() || null,
        payerKey: normPayer || null,
        lineHash: r.lineHash,
        matchStatus,
        matchConfidence,
        suggestedFlatId,
        suggestedPaymentId,
        candidateFlatsJson,
        ignoreReason: null,
        createdAt: now,
      };
    });

    // D1 parameter cap: insert in chunks of 5 rows
    for (let i = 0; i < toInsert.length; i += 5) {
      await db.insert(bankTransactions).values(toInsert.slice(i, i + 5)).onConflictDoNothing();
    }
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "reconciliation.import",
    entity: "bank_import",
    entityId: importId,
    diff: {
      fileName: body.fileName,
      rowsTotal: rows.length,
      rowsNew: newRows.length,
      rowsDuplicate: rows.length - newRows.length,
    },
  });

  const [created] = await db
    .select()
    .from(bankImports)
    .where(eq(bankImports.id, importId))
    .limit(1);

  return c.json({ import: created }, 201);
});

reconciliationRoutes.get("/imports", async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const rows = await db
    .select({
      id: bankImports.id,
      fileName: bankImports.fileName,
      periodFrom: bankImports.periodFrom,
      periodTo: bankImports.periodTo,
      rowsTotal: bankImports.rowsTotal,
      rowsNew: bankImports.rowsNew,
      rowsDuplicate: bankImports.rowsDuplicate,
      rowsMatched: bankImports.rowsMatched,
      status: bankImports.status,
      createdAt: bankImports.createdAt,
      uploadedByName: users.name,
    })
    .from(bankImports)
    .innerJoin(users, eq(bankImports.uploadedBy, users.id))
    .where(eq(bankImports.societyId, auth.societyId))
    .orderBy(desc(bankImports.createdAt))
    .limit(30);

  const importIds = rows.map((r) => r.id);
  const matchedCounts = new Map<string, number>();
  if (importIds.length > 0) {
    const matchedRows = await db
      .select({ importId: bankTransactions.importId })
      .from(bankTransactions)
      .where(
        and(
          eq(bankTransactions.societyId, auth.societyId),
          inArray(bankTransactions.importId, importIds),
          eq(bankTransactions.matchStatus, "matched"),
        ),
      );
    for (const m of matchedRows) {
      matchedCounts.set(m.importId, (matchedCounts.get(m.importId) ?? 0) + 1);
    }
  }

  return c.json({
    imports: rows.map((r) => ({
      ...r,
      rowsMatched: matchedCounts.get(r.id) ?? 0,
    })),
  });
});

reconciliationRoutes.get("/queue", async (c) => {
  const auth = c.get("auth");
  const importId = c.req.query("importId")?.trim();
  const db = drizzle(c.env.DB);

  const txns = await db
    .select()
    .from(bankTransactions)
    .where(
      importId
        ? and(
            eq(bankTransactions.societyId, auth.societyId),
            eq(bankTransactions.importId, importId),
            eq(bankTransactions.direction, "credit"),
          )
        : and(eq(bankTransactions.societyId, auth.societyId), eq(bankTransactions.direction, "credit")),
    )
    .orderBy(desc(bankTransactions.txnDate), desc(bankTransactions.createdAt))
    .limit(300);

  const [societyFlats, openBills, submittedPayments] = await Promise.all([
    db
      .select({ id: flats.id, flatNo: flats.flatNo, advancePaise: flats.advancePaise })
      .from(flats)
      .where(and(eq(flats.societyId, auth.societyId), isNull(flats.deletedAt)))
      .orderBy(flats.flatNo),
    db
      .select({
        flatId: bills.flatId,
        totalPaise: bills.totalPaise,
        arrearsPaise: bills.arrearsPaise,
        interestPaise: bills.interestPaise,
        paidPaise: bills.paidPaise,
      })
      .from(bills)
      .where(
        and(
          eq(bills.societyId, auth.societyId),
          inArray(bills.status, ["issued", "part_paid", "overdue"]),
        ),
      ),
    db
      .select({
        id: payments.id,
        flatId: payments.flatId,
        flatNo: flats.flatNo,
        amountPaise: payments.amountPaise,
        utr: payments.utr,
        createdAt: payments.createdAt,
      })
      .from(payments)
      .innerJoin(flats, eq(payments.flatId, flats.id))
      .where(and(eq(payments.societyId, auth.societyId), eq(payments.status, "submitted")))
      .orderBy(desc(payments.createdAt)),
  ]);

  const outstandingByFlat = new Map<string, number>();
  for (const b of openBills) {
    const due = Math.max(0, b.totalPaise + b.arrearsPaise + b.interestPaise - b.paidPaise);
    outstandingByFlat.set(b.flatId, (outstandingByFlat.get(b.flatId) ?? 0) + due);
  }

  const matchedPaymentIds = new Set(txns.map((t) => t.matchedPaymentId).filter(Boolean));
  const txnUtrs = new Set(txns.map((t) => t.utr?.trim().toLowerCase()).filter(Boolean));

  const submittedNotInBank = submittedPayments
    .filter(
      (p) =>
        !matchedPaymentIds.has(p.id) &&
        !(p.utr && txnUtrs.has(p.utr.trim().toLowerCase())),
    )
    .map((p) => {
      const ageDays = Math.floor(
        (Date.now() - new Date(p.createdAt).getTime()) / (24 * 3600 * 1000),
      );
      return { ...p, ageDays };
    });

  return c.json({
    transactions: txns,
    submittedNotInBank,
    flats: societyFlats.map((f) => ({
      ...f,
      outstandingPaise: outstandingByFlat.get(f.id) ?? 0,
    })),
  });
});

reconciliationRoutes.post("/transactions/:id/approve", async (c) => {
  const auth = c.get("auth");
  const txnId = c.req.param("id");
  const body = await c.req.json<{ flatId?: string }>().catch(() => ({} as { flatId?: string }));

  const db = drizzle(c.env.DB);
  const [txn] = await db
    .select()
    .from(bankTransactions)
    .where(and(eq(bankTransactions.societyId, auth.societyId), eq(bankTransactions.id, txnId)))
    .limit(1);

  if (!txn) {
    return c.json({ error: "NOT_FOUND", message: "Transaction not found" }, 404);
  }

  const targetFlatId = body.flatId || txn.suggestedFlatId;
  if (!targetFlatId) {
    return c.json({ error: "BAD_REQUEST", message: "flatId is required" }, 400);
  }

  try {
    const res = await approveSingleTransaction(db, {
      societyId: auth.societyId,
      actorUserId: auth.sub,
      actorFlatId: auth.flatId,
      txn,
      flatId: targetFlatId,
    });
    return c.json({ ok: true, ...res });
  } catch (err) {
    const status = (err as { status?: number }).status || 400;
    return c.json(
      { error: status === 403 ? "FORBIDDEN" : status === 409 ? "CONFLICT" : "BAD_REQUEST", message: (err as Error).message },
      status as 400 | 403 | 404 | 409,
    );
  }
});

reconciliationRoutes.post("/bulk-approve", async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{ transactionIds?: string[] }>();
  const ids = body.transactionIds ?? [];
  if (!Array.isArray(ids) || ids.length === 0) {
    return c.json({ error: "BAD_REQUEST", message: "transactionIds required" }, 400);
  }

  const db = drizzle(c.env.DB);
  const txns = await db
    .select()
    .from(bankTransactions)
    .where(and(eq(bankTransactions.societyId, auth.societyId), inArray(bankTransactions.id, ids)));

  let approvedCount = 0;
  const skipped: Array<{ id: string; reason: string }> = [];

  for (const txn of txns) {
    if (!txn.suggestedFlatId || (txn.matchConfidence !== "exact" && txn.matchConfidence !== "high")) {
      skipped.push({ id: txn.id, reason: "Not an exact/high confidence suggestion" });
      continue;
    }
    try {
      await approveSingleTransaction(db, {
        societyId: auth.societyId,
        actorUserId: auth.sub,
        actorFlatId: auth.flatId,
        txn,
        flatId: txn.suggestedFlatId,
      });
      approvedCount++;
    } catch (err) {
      skipped.push({ id: txn.id, reason: (err as Error).message });
    }
  }

  return c.json({ approvedCount, skipped });
});

reconciliationRoutes.post("/transactions/:id/ignore", async (c) => {
  const auth = c.get("auth");
  const txnId = c.req.param("id");
  const body = await c.req.json<{ reason?: string }>().catch(() => ({} as { reason?: string }));

  const db = drizzle(c.env.DB);
  const [txn] = await db
    .select()
    .from(bankTransactions)
    .where(and(eq(bankTransactions.societyId, auth.societyId), eq(bankTransactions.id, txnId)))
    .limit(1);

  if (!txn) {
    return c.json({ error: "NOT_FOUND", message: "Transaction not found" }, 404);
  }
  if (txn.matchStatus === "matched") {
    return c.json({ error: "CONFLICT", message: "Cannot ignore an already matched transaction" }, 409);
  }

  const reason = body.reason?.trim() || "other_income";
  await db
    .update(bankTransactions)
    .set({
      matchStatus: "ignored",
      ignoreReason: reason,
      matchedBy: auth.sub,
      matchedAt: nowIso(),
    })
    .where(eq(bankTransactions.id, txn.id));

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "reconciliation.ignore",
    entity: "bank_transaction",
    entityId: txn.id,
    diff: { reason, amountPaise: txn.amountPaise },
  });

  return c.json({ ok: true });
});

reconciliationRoutes.post("/imports/:id/rollback", async (c) => {
  const auth = c.get("auth");
  const importId = c.req.param("id");
  const db = drizzle(c.env.DB);

  const [imp] = await db
    .select()
    .from(bankImports)
    .where(and(eq(bankImports.societyId, auth.societyId), eq(bankImports.id, importId)))
    .limit(1);

  if (!imp) {
    return c.json({ error: "NOT_FOUND", message: "Import batch not found" }, 404);
  }
  if (imp.status === "rolled_back") {
    return c.json({ error: "CONFLICT", message: "Import batch already rolled back" }, 409);
  }

  const [matched] = await db
    .select({ id: bankTransactions.id })
    .from(bankTransactions)
    .where(
      and(
        eq(bankTransactions.societyId, auth.societyId),
        eq(bankTransactions.importId, importId),
        eq(bankTransactions.matchStatus, "matched"),
      ),
    )
    .limit(1);

  if (matched) {
    return c.json(
      {
        error: "CONFLICT",
        message: "Cannot roll back an import batch after one or more matches have been approved.",
      },
      409,
    );
  }

  await db
    .delete(bankTransactions)
    .where(and(eq(bankTransactions.societyId, auth.societyId), eq(bankTransactions.importId, importId)));

  await db
    .update(bankImports)
    .set({ status: "rolled_back" })
    .where(eq(bankImports.id, importId));

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "reconciliation.rollback",
    entity: "bank_import",
    entityId: importId,
    diff: { fileName: imp.fileName, rowsNew: imp.rowsNew },
  });

  return c.json({ ok: true });
});
