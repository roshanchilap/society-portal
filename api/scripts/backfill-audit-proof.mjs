#!/usr/bin/env node
import { DatabaseSync } from "node:sqlite";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const dbPath = args.find((a) => !a.startsWith("--"));

if (!dbPath) {
  console.error("Usage: node scripts/backfill-audit-proof.mjs [--dry-run] <path-to-sqlite.db>");
  process.exit(1);
}

const db = new DatabaseSync(dbPath);

const legacyBankDate = db
  .prepare(
    `SELECT COUNT(*) AS c FROM payments p
     WHERE p.bank_txn_date IS NULL
       AND (SELECT COUNT(*) FROM bank_transactions bt WHERE bt.matched_payment_id = p.id AND bt.match_status = 'matched') = 1`,
  )
  .get().c;

const ambiguousBankDate = db
  .prepare(
    `SELECT COUNT(*) AS c FROM payments p
     WHERE p.bank_txn_date IS NULL
       AND (SELECT COUNT(*) FROM bank_transactions bt WHERE bt.matched_payment_id = p.id AND bt.match_status = 'matched') > 1`,
  )
  .get().c;

const legacyExpenseMatch = db
  .prepare(
    `SELECT COUNT(*) AS c FROM bank_transactions bt
     WHERE bt.direction = 'debit'
       AND bt.match_status = 'matched'
       AND bt.ignore_reason LIKE 'expense:%'
       AND bt.matched_expense_id IS NULL
       AND EXISTS (SELECT 1 FROM expenses e WHERE e.id = substr(bt.ignore_reason, 9))`,
  )
  .get().c;

const legacyPaidAt = db
  .prepare(`SELECT COUNT(*) AS c FROM expenses WHERE status = 'paid' AND paid_at IS NULL`)
  .get().c;

const legacyOpeningRows = db
  .prepare(
    `SELECT id, society_id, totals_json, flat_snapshots_json FROM month_closings
     WHERE status IN ('approved', 'superseded')
       AND json_valid(totals_json)
       AND json_extract(totals_json, '$.isOpeningBaseline') = 1
       AND json_extract(totals_json, '$.openingAppliedAt') IS NULL`,
  )
  .all();

const safeOpeningIds = [];
const ambiguousOpeningIds = [];
const checkFlatAdv = db.prepare(`SELECT advance_paise FROM flats WHERE society_id = ? AND id = ?`);
const checkAnyBill = db.prepare(`SELECT 1 FROM bills WHERE society_id = ? AND flat_id = ? AND advance_applied_paise > 0 LIMIT 1`);
for (const row of legacyOpeningRows) {
  let snaps = [];
  try {
    snaps = JSON.parse(row.flat_snapshots_json || "[]");
  } catch {
    ambiguousOpeningIds.push(row.id);
    continue;
  }
  const allVerified = snaps.every((s) => {
    const need = Number(s.closingAdvancePaise || 0);
    if (need <= 0) return true;
    const f = checkFlatAdv.get(row.society_id, s.flatId);
    if (f && Number(f.advance_paise || 0) >= need) return true;
    return Boolean(checkAnyBill.get(row.society_id, s.flatId));
  });
  if (allVerified) safeOpeningIds.push(row.id);
  else ambiguousOpeningIds.push(row.id);
}

console.log(
  JSON.stringify(
    {
      dryRun,
      counts: {
        paymentsBankTxnDate: legacyBankDate,
        ambiguousBankDateSkipped: ambiguousBankDate,
        bankTxnMatchedExpenseId: legacyExpenseMatch,
        expensesPaidAt: legacyPaidAt,
        monthClosingsOpeningAppliedAt: safeOpeningIds.length,
        ambiguousOpeningBaselinesSkipped: ambiguousOpeningIds.length,
      },
      ambiguousOpeningIds,
    },
    null,
    2,
  ),
);

if (!dryRun) {
  db.exec(`
    BEGIN;
    UPDATE payments SET bank_txn_date = (
      SELECT bt.txn_date FROM bank_transactions bt
      WHERE bt.matched_payment_id = payments.id AND bt.match_status = 'matched'
      ORDER BY bt.matched_at DESC, bt.txn_date DESC, bt.id DESC
      LIMIT 1
    )
    WHERE bank_txn_date IS NULL
      AND (SELECT COUNT(*) FROM bank_transactions bt WHERE bt.matched_payment_id = payments.id AND bt.match_status = 'matched') = 1;

    UPDATE bank_transactions SET matched_expense_id = substr(ignore_reason, 9)
    WHERE direction = 'debit' AND match_status = 'matched'
      AND ignore_reason LIKE 'expense:%' AND matched_expense_id IS NULL
      AND EXISTS (SELECT 1 FROM expenses e WHERE e.id = substr(bank_transactions.ignore_reason, 9));

    UPDATE expenses SET paid_at = COALESCE(approved_at, expense_date || 'T00:00:00.000Z')
    WHERE status = 'paid' AND paid_at IS NULL;
  `);
  const stampOpening = db.prepare(
    `UPDATE month_closings SET totals_json = json_set(totals_json, '$.openingAppliedAt', COALESCE(approved_at, proposed_at)) WHERE id = ?`,
  );
  for (const oid of safeOpeningIds) {
    stampOpening.run(oid);
  }
  db.exec(`COMMIT;`);
  console.log("Backfill applied.");
}
