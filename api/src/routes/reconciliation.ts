import { and, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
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

// Strictly Treasurer and Chairman only (Secretary excluded from reconciliation)
reconciliationRoutes.use("*", requireAuth, requireRole("chairman", "treasurer"));

const MAX_IMPORT_ROWS = 5000;
const MAX_AMOUNT_PAISE = 100_00_00_000; // ₹10 crore safety cap per bank row
const PLACEHOLDER_UTRS = new Set(["-", "--", "na", "n/a", "nil", "none", "null", "0"]);

export interface ParsedBankRowInput {
  txnDate: string;
  amountPaise: number;
  direction: "credit" | "debit";
  narration: string;
  utr?: string | null;
  payerKey?: string | null;
  lineHash?: string; // Ignored server-side; recomputed canonically
}

/** Bank statement rows are always UPI or Bank — never cash-box inflow even if narration says CASH. */
function inferMethodFromNarration(narration: string): "upi" | "bank" {
  return narration.toUpperCase().includes("UPI") ? "upi" : "bank";
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isValidCalendarDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function normalizeNarration(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 500);
}

function cleanUtrValue(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim().slice(0, 64);
  if (!s || PLACEHOLDER_UTRS.has(s.toLowerCase())) return null;
  return s;
}

function normalizePayerKey(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim().toLowerCase().slice(0, 120);
  if (!s) return null;
  // Do not treat bare 10-digit contact numbers as payer keys
  if (/^[6-9]\d{9}$/.test(s)) return null;
  return s;
}

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Canonical server-side line hash (independent of balance column, spacing, or client hash). */
async function computeServerLineHash(
  societyId: string,
  row: { txnDate: string; amountPaise: number; direction: string; utr: string | null; narration: string },
  occurrence: number,
): Promise<string> {
  const normNarr = normalizeNarration(row.narration);
  const normUtr = (row.utr ?? "").trim().toLowerCase();
  const base = `${societyId}|${row.txnDate}|${row.amountPaise}|${row.direction}|${normUtr}|${normNarr}|${occurrence}`;
  return sha256Hex(base);
}

/** Strictly counts Chairman and Treasurer only (Secretary is NOT a reconciliation approver). */
async function hasOtherReconApprover(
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
        sql`${societyMembers.role} IN ('chairman', 'treasurer')`,
        sql`${societyMembers.userId} != ${userId}`,
      ),
    )
    .limit(1);
  return others.length > 0;
}

/** Multi-flat / shared-payer safe upsert on (society_id, payer_key, flat_id). */
async function upsertPayerMapping(
  db: DrizzleD1Database,
  societyId: string,
  payerKey: string | null | undefined,
  flatId: string,
) {
  const norm = normalizePayerKey(payerKey);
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
      target: [payerMappings.societyId, payerMappings.payerKey, payerMappings.flatId],
      set: {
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
    importUploadedBy: string;
    forceMismatchOverride?: boolean;
  },
): Promise<{ paymentId: string; receiptNo: string }> {
  const { societyId, actorUserId, actorFlatId, txn, flatId, importUploadedBy } = opts;

  if (txn.direction !== "credit") {
    throw Object.assign(new Error("Only credit transactions can be approved"), { status: 400 });
  }
  if (txn.matchStatus === "ignored") {
    throw Object.assign(new Error("Ignored transactions cannot be approved. Unignore first."), {
      status: 409,
    });
  }
  if (txn.matchStatus === "matched") {
    throw Object.assign(new Error("Transaction already matched"), { status: 409 });
  }

  const [flat] = await db
    .select({ id: flats.id, flatNo: flats.flatNo })
    .from(flats)
    .where(and(eq(flats.societyId, societyId), eq(flats.id, flatId), isNull(flats.deletedAt)))
    .limit(1);
  if (!flat) {
    throw Object.assign(new Error("Target flat not found"), { status: 404 });
  }

  const otherApproverExists = await hasOtherReconApprover(db, societyId, actorUserId);

  // Maker-checker: importer cannot approve own imported rows when another Chairman/Treasurer exists
  if (otherApproverExists && importUploadedBy === actorUserId) {
    throw Object.assign(
      new Error("Maker-checker rule: another office bearer must approve rows you imported."),
      { status: 403 },
    );
  }

  // Self-verification block (own flat only)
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
      new Error(`Month ${txnPeriod} is closed. Book a correction/adjustment in an open month.`),
      { status: 409 },
    );
  }

  const cleanUtr = cleanUtrValue(txn.utr);

  // Re-match submitted payment at approve time (handles resident submitting UTR *after* import)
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
  if (!submittedPayment && cleanUtr) {
    const [byUtr] = await db
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.societyId, societyId),
          sql`lower(trim(${payments.utr})) = ${cleanUtr.toLowerCase()}`,
          eq(payments.status, "submitted"),
        ),
      )
      .limit(1);
    if (byUtr) {
      if (byUtr.flatId !== flatId) {
        throw Object.assign(
          new Error(
            `UTR ${cleanUtr} is already submitted by another flat. Resolve the mismatch first.`,
          ),
          { status: 409 },
        );
      }
      submittedPayment = byUtr;
    }
  }

  // D11: never link a fake submitted UTR A using bank credit B
  if (submittedPayment) {
    const pUtr = cleanUtrValue(submittedPayment.utr);
    if (cleanUtr && pUtr && pUtr.toLowerCase() !== cleanUtr.toLowerCase()) {
      throw Object.assign(
        new Error("Submitted payment UTR does not match bank transaction UTR."),
        { status: 409 },
      );
    }
    if (submittedPayment.amountPaise !== txn.amountPaise) {
      throw Object.assign(
        new Error("Submitted payment amount does not match bank transaction amount."),
        { status: 409 },
      );
    }
  }

  // B5: Duplicate UTR check includes BOTH submitted and verified payments (excluding linked submittedPayment)
  if (cleanUtr) {
    const [dupPayment] = await db
      .select({ id: payments.id, status: payments.status })
      .from(payments)
      .where(
        and(
          eq(payments.societyId, societyId),
          sql`lower(trim(${payments.utr})) = ${cleanUtr.toLowerCase()}`,
          inArray(payments.status, ["submitted", "verified"]),
          ...(submittedPayment ? [sql`${payments.id} != ${submittedPayment.id}`] : []),
        ),
      )
      .limit(1);
    if (dupPayment) {
      throw Object.assign(
        new Error(
          `Duplicate UTR: ${cleanUtr} already exists on a ${dupPayment.status} payment.`,
        ),
        { status: 409 },
      );
    }
  }

  // A1: Claim-first conditional update unmatched/suggested -> matched
  const now = nowIso();
  const [claimed] = await db
    .update(bankTransactions)
    .set({
      matchStatus: "matched",
      matchedFlatId: flatId,
      matchedBy: actorUserId,
      matchedAt: now,
    })
    .where(
      and(
        eq(bankTransactions.societyId, societyId),
        eq(bankTransactions.id, txn.id),
        inArray(bankTransactions.matchStatus, ["unmatched", "suggested"]),
      ),
    )
    .returning({ id: bankTransactions.id });

  if (!claimed) {
    throw Object.assign(new Error("Transaction already matched or ignored"), { status: 409 });
  }

  let createdNewPayment = false;
  let paymentId: string;
  try {
    if (submittedPayment) {
      paymentId = submittedPayment.id;
    } else {
      paymentId = newId();
      createdNewPayment = true;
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
        createdAt: now,
      });
    }

    const { receiptNo, allocatedPaise, advanceAddedPaise } = await verifyAndAllocatePayment(db, {
      societyId,
      paymentId,
      flatId,
      amountPaise: submittedPayment ? submittedPayment.amountPaise : txn.amountPaise,
      verifiedBy: actorUserId,
    });

    await db
      .update(bankTransactions)
      .set({ matchedPaymentId: paymentId })
      .where(and(eq(bankTransactions.societyId, societyId), eq(bankTransactions.id, txn.id)));

    // Single rowsMatched increment (duplicate removed)
    await db
      .update(bankImports)
      .set({ rowsMatched: sql`${bankImports.rowsMatched} + 1` })
      .where(and(eq(bankImports.societyId, societyId), eq(bankImports.id, txn.importId)));

    await upsertPayerMapping(db, societyId, txn.payerKey, flatId);

    await writeAuditLog(db, {
      societyId,
      userId: actorUserId,
      action: "reconciliation.approve",
      entity: "bank_transaction",
      entityId: txn.id,
      diff: {
        flatId,
        flatNo: flat.flatNo,
        paymentId,
        linkedSubmitted: Boolean(submittedPayment),
        receiptNo,
        utr: cleanUtr,
        txnDate: txn.txnDate,
        amountPaise: txn.amountPaise,
        allocatedPaise,
        advanceAddedPaise,
      },
    });

    return { paymentId, receiptNo };
  } catch (err) {
    // Revert claim cleanly if downstream verification/insert failed
    if (createdNewPayment) {
      await db.delete(payments).where(eq(payments.id, paymentId!)).catch(() => {});
    }
    await db
      .update(bankTransactions)
      .set({
        matchStatus: txn.matchStatus,
        matchedFlatId: null,
        matchedPaymentId: null,
        matchedBy: null,
        matchedAt: null,
      })
      .where(eq(bankTransactions.id, txn.id))
      .catch(() => {});
    throw err;
  }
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

/** Privacy-safe preview: accepts { hashes: string[] } (never requires full statement rows). */
reconciliationRoutes.post("/preview", async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{ hashes?: string[]; rows?: ParsedBankRowInput[] }>();

  let hashes: string[] = [];
  let totalCreditPaise = 0;
  let periodFrom = "";
  let periodTo = "";

  if (Array.isArray(body.hashes) && body.hashes.length > 0) {
    if (body.hashes.length > MAX_IMPORT_ROWS) {
      return c.json(
        { error: "PAYLOAD_TOO_LARGE", message: `Maximum ${MAX_IMPORT_ROWS} rows per upload` },
        413,
      );
    }
    hashes = body.hashes.filter((h): h is string => typeof h === "string" && h.length > 0 && h.length <= 128);
  } else if (Array.isArray(body.rows) && body.rows.length > 0) {
    if (body.rows.length > MAX_IMPORT_ROWS) {
      return c.json(
        { error: "PAYLOAD_TOO_LARGE", message: `Maximum ${MAX_IMPORT_ROWS} rows per upload` },
        413,
      );
    }
    const occ = new Map<string, number>();
    for (const r of body.rows) {
      if (!isValidCalendarDate(r.txnDate) || !Number.isSafeInteger(r.amountPaise) || r.amountPaise <= 0) {
        continue;
      }
      const cleanUtr = cleanUtrValue(r.utr);
      const baseKey = `${r.txnDate}|${r.amountPaise}|${r.direction}|${(cleanUtr ?? "").toLowerCase()}|${normalizeNarration(r.narration)}`;
      const countIdx = (occ.get(baseKey) ?? 0) + 1;
      occ.set(baseKey, countIdx);
      hashes.push(await computeServerLineHash(auth.societyId, { ...r, utr: cleanUtr }, countIdx));
      if (!periodFrom || r.txnDate < periodFrom) periodFrom = r.txnDate;
      if (!periodTo || r.txnDate > periodTo) periodTo = r.txnDate;
    }
  } else {
    return c.json({ error: "BAD_REQUEST", message: "No hashes provided" }, 400);
  }

  const db = drizzle(c.env.DB);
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

  const seenInBatch = new Set<string>();
  let rowsNew = 0;
  let rowsDuplicate = 0;
  for (const h of hashes) {
    if (existingSet.has(h) || seenInBatch.has(h)) {
      rowsDuplicate++;
    } else {
      seenInBatch.add(h);
      rowsNew++;
    }
  }

  if (Array.isArray(body.rows) && body.rows.length > 0) {
    for (let i = 0; i < Math.min(hashes.length, body.rows.length); i++) {
      if (!existingSet.has(hashes[i]) && body.rows[i].direction === "credit") {
        totalCreditPaise += Number(body.rows[i].amountPaise || 0);
      }
    }
  }

  return c.json({
    rowsTotal: hashes.length,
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

  // C8: Strict server-side validation
  const normalizedRows: Array<{
    txnDate: string;
    amountPaise: number;
    direction: "credit" | "debit";
    narration: string;
    utr: string | null;
    payerKey: string | null;
    lineHash: string;
  }> = [];
  const occCounter = new Map<string, number>();

  for (const r of rows) {
    if (!isValidCalendarDate(r.txnDate)) {
      return c.json({ error: "BAD_REQUEST", message: `Invalid calendar date: ${r.txnDate}` }, 400);
    }
    if (!Number.isSafeInteger(r.amountPaise) || r.amountPaise <= 0 || r.amountPaise > MAX_AMOUNT_PAISE) {
      return c.json(
        { error: "BAD_REQUEST", message: "Row amount must be a positive safe integer within limits" },
        400,
      );
    }
    if (r.direction !== "credit" && r.direction !== "debit") {
      return c.json({ error: "BAD_REQUEST", message: "Row direction must be 'credit' or 'debit'" }, 400);
    }
    const cleanUtr = cleanUtrValue(r.utr);
    const cleanNarr = (r.narration ?? "").trim().slice(0, 500);
    if (!cleanNarr && !cleanUtr) {
      return c.json(
        { error: "BAD_REQUEST", message: "Each row must have either narration or a valid UTR" },
        400,
      );
    }
    const narrFinal = cleanNarr || `UTR ${cleanUtr}`;
    const baseKey = `${r.txnDate}|${r.amountPaise}|${r.direction}|${(cleanUtr ?? "").toLowerCase()}|${normalizeNarration(narrFinal)}`;
    const occ = (occCounter.get(baseKey) ?? 0) + 1;
    occCounter.set(baseKey, occ);
    // C7: Always recompute canonical lineHash server-side (ignore client lineHash)
    const serverHash = await computeServerLineHash(
      auth.societyId,
      { txnDate: r.txnDate, amountPaise: r.amountPaise, direction: r.direction, utr: cleanUtr, narration: narrFinal },
      occ,
    );
    normalizedRows.push({
      txnDate: r.txnDate,
      amountPaise: r.amountPaise,
      direction: r.direction,
      narration: narrFinal,
      utr: cleanUtr,
      payerKey: normalizePayerKey(r.payerKey),
      lineHash: serverHash,
    });
  }

  const db = drizzle(c.env.DB);
  const hashes = normalizedRows.map((r) => r.lineHash);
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

  // Deduplicate both against DB and intra-file
  const seenBatch = new Set<string>();
  const newRows: typeof normalizedRows = [];
  for (const r of normalizedRows) {
    if (existingSet.has(r.lineHash) || seenBatch.has(r.lineHash)) continue;
    seenBatch.add(r.lineHash);
    newRows.push(r);
  }

  const importId = newId();
  const now = nowIso();
  const dates = normalizedRows.map((r) => r.txnDate).sort();

  const batchStmts: BatchItem<"sqlite">[] = [
    db.insert(bankImports).values({
      id: importId,
      societyId: auth.societyId,
      uploadedBy: auth.sub,
      fileName: (body.fileName || "statement.csv").slice(0, 120),
      periodFrom: dates[0] || now.slice(0, 10),
      periodTo: dates[dates.length - 1] || now.slice(0, 10),
      rowsTotal: normalizedRows.length,
      rowsNew: newRows.length,
      rowsDuplicate: normalizedRows.length - newRows.length,
      rowsMatched: 0,
      status: "applied",
      createdAt: now,
    }),
  ];

  if (newRows.length > 0) {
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
      const pUtr = cleanUtrValue(p.utr);
      if (pUtr) submittedByUtr.set(pUtr.toLowerCase(), p);
      const list = submittedByFlat.get(p.flatId) ?? [];
      list.push(p);
      submittedByFlat.set(p.flatId, list);
    }

    // D12: Multi-flat / shared payer mappings grouped by payerKey
    const mappingsByPayer = new Map<string, Array<typeof payerMappings.$inferSelect>>();
    for (const m of mappings) {
      const key = m.payerKey.toLowerCase();
      const arr = mappingsByPayer.get(key) ?? [];
      arr.push(m);
      mappingsByPayer.set(key, arr);
    }

    const toInsert = newRows.map((r) => {
      if (r.direction === "debit") {
        // C8: Minimal fields stored for debit rows
        return {
          id: newId(),
          societyId: auth.societyId,
          importId,
          txnDate: r.txnDate,
          amountPaise: r.amountPaise,
          direction: "debit",
          narration: r.narration.slice(0, 120),
          utr: null,
          payerKey: null,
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
      let ignoreReason: string | null = null;

      // 1. EXACT: UTR matches a submitted payment in same society
      const utrMatch = normUtr ? submittedByUtr.get(normUtr) : undefined;
      if (utrMatch) {
        if (utrMatch.amountPaise === r.amountPaise) {
          matchStatus = "suggested";
          matchConfidence = "exact";
          suggestedFlatId = utrMatch.flatId;
          suggestedPaymentId = utrMatch.id;
        } else {
          // D10: UTR present but amount mismatch -> flag & block weaker payer/narration match!
          matchStatus = "unmatched";
          matchConfidence = "none";
          ignoreReason = "utr_amount_mismatch";
          candidateFlatsJson = JSON.stringify([utrMatch.flatId]);
        }
      } else if (normPayer && mappingsByPayer.has(normPayer)) {
        // 2. HIGH / MEDIUM: learned payer_key mapping (confirmedCount >= 2 & single flat for HIGH)
        const mappedList = mappingsByPayer.get(normPayer)!;
        if (mappedList.length === 1) {
          const single = mappedList[0];
          const flatOut = outstandingByFlat.get(single.flatId) ?? 0;
          const subForFlat = submittedByFlat.get(single.flatId) ?? [];
          const matchingSub = subForFlat.find((p) => p.amountPaise === r.amountPaise);
          if (single.confirmedCount >= 2 && (matchingSub || (flatOut > 0 && r.amountPaise <= flatOut + 500000))) {
            matchStatus = "suggested";
            matchConfidence = "high";
            suggestedFlatId = single.flatId;
            suggestedPaymentId = matchingSub?.id ?? null;
          } else if (matchingSub || flatOut > 0) {
            matchStatus = "suggested";
            matchConfidence = "medium";
            suggestedFlatId = single.flatId;
            suggestedPaymentId = matchingSub?.id ?? null;
          }
        } else {
          // Shared/multi-flat payer: list all mapped flats for manual decision
          candidateFlatsJson = JSON.stringify(mappedList.map((m) => m.flatId));
        }
      }

      // 3. MEDIUM: narration contains flat_no (word boundary) or member name + amount fits (unless UTR mismatch flagged)
      if (matchConfidence === "none" && ignoreReason !== "utr_amount_mismatch" && !candidateFlatsJson) {
        const upperNarr = r.narration.toUpperCase();
        const lowerNarr = r.narration.toLowerCase();
        const candidates = new Set<string>();

        for (const f of societyFlats) {
          const flatRe = new RegExp(`\\b${escapeRegex(f.flatNo.toUpperCase())}\\b`);
          const flatOut = outstandingByFlat.get(f.id) ?? 0;
          const subMatch = (submittedByFlat.get(f.id) ?? []).some(
            (p) => p.amountPaise === r.amountPaise,
          );
          const amountFits = subMatch || (flatOut > 0 && r.amountPaise <= flatOut);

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
          const amountFits = subMatch || (flatOut > 0 && r.amountPaise <= flatOut);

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
        narration: r.narration,
        utr: r.utr,
        payerKey: normPayer || null,
        lineHash: r.lineHash,
        matchStatus,
        matchConfidence,
        suggestedFlatId,
        suggestedPaymentId,
        candidateFlatsJson,
        ignoreReason,
        createdAt: now,
      };
    });

    for (let i = 0; i < toInsert.length; i += 5) {
      batchStmts.push(
        db.insert(bankTransactions).values(toInsert.slice(i, i + 5)).onConflictDoNothing(),
      );
    }
  }

  // A4: Insert bank_imports + bank_transactions atomically in one db.batch
  await db.batch(batchStmts as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "reconciliation.import",
    entity: "bank_import",
    entityId: importId,
    diff: {
      fileName: body.fileName,
      rowsTotal: normalizedRows.length,
      rowsNew: newRows.length,
      rowsDuplicate: normalizedRows.length - newRows.length,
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

/** Paginated queue endpoint; NEVER returns lineHash. Checks submittedNotInBank against full DB. */
reconciliationRoutes.get("/queue", async (c) => {
  const auth = c.get("auth");
  const importId = c.req.query("importId")?.trim();
  const statusFilter = c.req.query("status")?.trim();
  const page = Math.max(1, Number.parseInt(c.req.query("page") || "1", 10) || 1);
  const limit = Math.min(200, Math.max(1, Number.parseInt(c.req.query("limit") || "100", 10) || 100));
  const offset = (page - 1) * limit;

  const db = drizzle(c.env.DB);
  const conds = [
    eq(bankTransactions.societyId, auth.societyId),
    eq(bankTransactions.direction, "credit"),
  ];
  if (importId) conds.push(eq(bankTransactions.importId, importId));
  if (statusFilter && ["unmatched", "suggested", "matched", "ignored"].includes(statusFilter)) {
    conds.push(eq(bankTransactions.matchStatus, statusFilter));
  }

  const [{ total }] = await db
    .select({ total: count() })
    .from(bankTransactions)
    .where(and(...conds));

  const txns = await db
    .select({
      id: bankTransactions.id,
      importId: bankTransactions.importId,
      txnDate: bankTransactions.txnDate,
      amountPaise: bankTransactions.amountPaise,
      direction: bankTransactions.direction,
      narration: bankTransactions.narration,
      utr: bankTransactions.utr,
      payerKey: bankTransactions.payerKey,
      matchStatus: bankTransactions.matchStatus,
      matchConfidence: bankTransactions.matchConfidence,
      suggestedFlatId: bankTransactions.suggestedFlatId,
      suggestedPaymentId: bankTransactions.suggestedPaymentId,
      candidateFlatsJson: bankTransactions.candidateFlatsJson,
      matchedFlatId: bankTransactions.matchedFlatId,
      matchedPaymentId: bankTransactions.matchedPaymentId,
      ignoreReason: bankTransactions.ignoreReason,
      matchedBy: bankTransactions.matchedBy,
      matchedAt: bankTransactions.matchedAt,
      createdAt: bankTransactions.createdAt,
    })
    .from(bankTransactions)
    .where(and(...conds))
    .orderBy(desc(bankTransactions.txnDate), desc(bankTransactions.createdAt))
    .limit(limit)
    .offset(offset);

  // Full-DB check for submittedNotInBank (no 300 truncation)
  const [societyFlats, openBills, submittedPayments, allBankRefs] = await Promise.all([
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
    db
      .select({
        matchedPaymentId: bankTransactions.matchedPaymentId,
        utr: bankTransactions.utr,
      })
      .from(bankTransactions)
      .where(and(eq(bankTransactions.societyId, auth.societyId), eq(bankTransactions.direction, "credit"))),
  ]);

  const outstandingByFlat = new Map<string, number>();
  for (const b of openBills) {
    const due = Math.max(0, b.totalPaise + b.arrearsPaise + b.interestPaise - b.paidPaise);
    outstandingByFlat.set(b.flatId, (outstandingByFlat.get(b.flatId) ?? 0) + due);
  }

  const matchedPaymentIds = new Set(allBankRefs.map((t) => t.matchedPaymentId).filter(Boolean));
  const txnUtrs = new Set(allBankRefs.map((t) => t.utr?.trim().toLowerCase()).filter(Boolean));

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
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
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
  const [txnRow] = await db
    .select({
      txn: bankTransactions,
      uploadedBy: bankImports.uploadedBy,
    })
    .from(bankTransactions)
    .innerJoin(bankImports, eq(bankTransactions.importId, bankImports.id))
    .where(and(eq(bankTransactions.societyId, auth.societyId), eq(bankTransactions.id, txnId)))
    .limit(1);

  if (!txnRow) {
    return c.json({ error: "NOT_FOUND", message: "Transaction not found" }, 404);
  }

  const targetFlatId = body.flatId || txnRow.txn.suggestedFlatId;
  if (!targetFlatId) {
    return c.json({ error: "BAD_REQUEST", message: "flatId is required" }, 400);
  }

  try {
    const res = await approveSingleTransaction(db, {
      societyId: auth.societyId,
      actorUserId: auth.sub,
      actorFlatId: auth.flatId,
      txn: txnRow.txn,
      flatId: targetFlatId,
      importUploadedBy: txnRow.uploadedBy,
    });
    return c.json({ ok: true, ...res });
  } catch (err) {
    const status = (err as { status?: number }).status || 400;
    return c.json(
      {
        error: status === 403 ? "FORBIDDEN" : status === 409 ? "CONFLICT" : "BAD_REQUEST",
        message: (err as Error).message,
      },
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
  const txnRows = await db
    .select({
      txn: bankTransactions,
      uploadedBy: bankImports.uploadedBy,
    })
    .from(bankTransactions)
    .innerJoin(bankImports, eq(bankTransactions.importId, bankImports.id))
    .where(and(eq(bankTransactions.societyId, auth.societyId), inArray(bankTransactions.id, ids)));

  let approvedCount = 0;
  const skipped: Array<{ id: string; reason: string }> = [];

  for (const row of txnRows) {
    const txn = row.txn;
    if (txn.matchStatus === "ignored") {
      skipped.push({ id: txn.id, reason: "Ignored transaction cannot be bulk-approved" });
      continue;
    }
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
        importUploadedBy: row.uploadedBy,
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

  const reason = body.reason?.trim() || "other_income";
  const [claimed] = await db
    .update(bankTransactions)
    .set({
      matchStatus: "ignored",
      ignoreReason: reason,
      matchedBy: auth.sub,
      matchedAt: nowIso(),
    })
    .where(
      and(
        eq(bankTransactions.societyId, auth.societyId),
        eq(bankTransactions.id, txn.id),
        inArray(bankTransactions.matchStatus, ["unmatched", "suggested"]),
      ),
    )
    .returning({ id: bankTransactions.id });

  if (!claimed) {
    return c.json({ error: "CONFLICT", message: "Cannot ignore a matched or already ignored transaction" }, 409);
  }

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

reconciliationRoutes.post("/transactions/:id/unignore", async (c) => {
  const auth = c.get("auth");
  const txnId = c.req.param("id");
  const db = drizzle(c.env.DB);

  const [txn] = await db
    .select()
    .from(bankTransactions)
    .where(and(eq(bankTransactions.societyId, auth.societyId), eq(bankTransactions.id, txnId)))
    .limit(1);

  if (!txn) {
    return c.json({ error: "NOT_FOUND", message: "Transaction not found" }, 404);
  }
  if (txn.direction !== "credit") {
    return c.json({ error: "BAD_REQUEST", message: "Debit transactions cannot be unignored" }, 400);
  }

  const [restored] = await db
    .update(bankTransactions)
    .set({
      matchStatus: txn.suggestedFlatId ? "suggested" : "unmatched",
      ignoreReason: null,
      matchedBy: null,
      matchedAt: null,
    })
    .where(
      and(
        eq(bankTransactions.societyId, auth.societyId),
        eq(bankTransactions.id, txn.id),
        eq(bankTransactions.matchStatus, "ignored"),
      ),
    )
    .returning({ id: bankTransactions.id });

  if (!restored) {
    return c.json({ error: "CONFLICT", message: "Transaction is not currently ignored" }, 409);
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "reconciliation.unignore",
    entity: "bank_transaction",
    entityId: txn.id,
    diff: { amountPaise: txn.amountPaise },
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

  const [claimed] = await db
    .update(bankImports)
    .set({ status: "rolled_back" })
    .where(
      and(
        eq(bankImports.societyId, auth.societyId),
        eq(bankImports.id, importId),
        eq(bankImports.status, "applied"),
      ),
    )
    .returning({ id: bankImports.id });
  if (!claimed) {
    return c.json({ error: "CONFLICT", message: "Import batch already rolled back" }, 409);
  }

  await db
    .delete(bankTransactions)
    .where(and(eq(bankTransactions.societyId, auth.societyId), eq(bankTransactions.importId, importId)));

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
