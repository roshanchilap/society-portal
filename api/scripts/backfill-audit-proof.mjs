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
       AND EXISTS (SELECT 1 FROM bank_transactions bt WHERE bt.matched_payment_id = p.id AND bt.match_status = 'matched')`,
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

const legacyOpeningMarker = db
  .prepare(
    `SELECT COUNT(*) AS c FROM month_closings
     WHERE status IN ('approved', 'superseded')
       AND json_valid(totals_json)
       AND json_extract(totals_json, '$.isOpeningBaseline') = 1
       AND json_extract(totals_json, '$.openingAppliedAt') IS NULL`,
  )
  .get().c;

console.log(
  JSON.stringify(
    {
      dryRun,
      counts: {
        paymentsBankTxnDate: legacyBankDate,
        bankTxnMatchedExpenseId: legacyExpenseMatch,
        expensesPaidAt: legacyPaidAt,
        monthClosingsOpeningAppliedAt: legacyOpeningMarker,
      },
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
      LIMIT 1
    )
    WHERE bank_txn_date IS NULL
      AND EXISTS (SELECT 1 FROM bank_transactions bt WHERE bt.matched_payment_id = payments.id AND bt.match_status = 'matched');

    UPDATE bank_transactions SET matched_expense_id = substr(ignore_reason, 9)
    WHERE direction = 'debit' AND match_status = 'matched'
      AND ignore_reason LIKE 'expense:%' AND matched_expense_id IS NULL
      AND EXISTS (SELECT 1 FROM expenses e WHERE e.id = substr(bank_transactions.ignore_reason, 9));

    UPDATE expenses SET paid_at = COALESCE(approved_at, expense_date || 'T00:00:00.000Z')
    WHERE status = 'paid' AND paid_at IS NULL;

    UPDATE month_closings SET totals_json = json_set(totals_json, '$.openingAppliedAt', COALESCE(approved_at, proposed_at))
    WHERE status IN ('approved', 'superseded') AND json_valid(totals_json)
      AND json_extract(totals_json, '$.isOpeningBaseline') = 1
      AND json_extract(totals_json, '$.openingAppliedAt') IS NULL;
    COMMIT;
  `);
  console.log("Backfill applied.");
}
