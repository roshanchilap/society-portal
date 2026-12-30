-- Add original_payment_id to billing_adjustments for exact per-payment reversal capping
ALTER TABLE `billing_adjustments` ADD `original_payment_id` text REFERENCES `payments`(`id`) ON DELETE set null;
--> statement-breakpoint
-- Add matched_expense_id to bank_transactions with unique partial index to prevent debit double-matching
ALTER TABLE `bank_transactions` ADD `matched_expense_id` text REFERENCES `expenses`(`id`) ON DELETE set null;
--> statement-breakpoint
UPDATE `bank_transactions`
SET `matched_expense_id` = substr(`ignore_reason`, 9)
WHERE `direction` = 'debit'
  AND `match_status` = 'matched'
  AND `ignore_reason` LIKE 'expense:%'
  AND `matched_expense_id` IS NULL
  AND EXISTS (SELECT 1 FROM `expenses` e WHERE e.id = substr(`bank_transactions`.`ignore_reason`, 9));
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `uq_bank_txn_matched_expense`
  ON `bank_transactions` (`society_id`, `matched_expense_id`)
  WHERE `matched_expense_id` IS NOT NULL AND `match_status` = 'matched';
--> statement-breakpoint
-- Backfill payments.bank_txn_date for legacy matched bank payments
UPDATE `payments`
SET `bank_txn_date` = (
  SELECT bt.txn_date FROM `bank_transactions` bt
  WHERE bt.matched_payment_id = `payments`.`id` AND bt.match_status = 'matched'
  LIMIT 1
)
WHERE `bank_txn_date` IS NULL
  AND EXISTS (
    SELECT 1 FROM `bank_transactions` bt
    WHERE bt.matched_payment_id = `payments`.`id` AND bt.match_status = 'matched'
  );
--> statement-breakpoint
-- Backfill expenses.paid_at for legacy paid expenses
UPDATE `expenses`
SET `paid_at` = COALESCE(`approved_at`, `expense_date` || 'T00:00:00.000Z')
WHERE `status` = 'paid' AND `paid_at` IS NULL;
--> statement-breakpoint
-- Backfill legacy approved opening baseline closings missing openingAppliedAt marker
UPDATE `month_closings`
SET `totals_json` = json_set(`totals_json`, '$.openingAppliedAt', COALESCE(`approved_at`, `proposed_at`))
WHERE `status` IN ('approved', 'superseded')
  AND json_valid(`totals_json`)
  AND json_extract(`totals_json`, '$.isOpeningBaseline') = 1
  AND json_extract(`totals_json`, '$.openingAppliedAt') IS NULL;
