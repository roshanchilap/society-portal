-- Add original_payment_id to billing_adjustments for exact per-payment reversal capping
ALTER TABLE `billing_adjustments` ADD `original_payment_id` text REFERENCES `payments`(`id`) ON DELETE set null;
--> statement-breakpoint
-- Add matched_expense_id to bank_transactions with unique partial index to prevent debit double-matching
ALTER TABLE `bank_transactions` ADD `matched_expense_id` text REFERENCES `expenses`(`id`) ON DELETE set null;
--> statement-breakpoint
-- Backfill matched_expense_id from ignore_reason, validated: same society, debit, expense exists.
-- Ambiguous legacy rows (same expense claimed by 2+ txns) are deduped below before the index.
UPDATE `bank_transactions`
SET `matched_expense_id` = substr(`ignore_reason`, 9)
WHERE `direction` = 'debit'
  AND `match_status` = 'matched'
  AND `ignore_reason` LIKE 'expense:%'
  AND `matched_expense_id` IS NULL
  AND EXISTS (
    SELECT 1 FROM `expenses` e
    WHERE e.id = substr(`bank_transactions`.`ignore_reason`, 9)
      AND e.society_id = `bank_transactions`.`society_id`
  );
--> statement-breakpoint
-- Dedupe duplicate matched-expense links so the unique index below can never fail:
-- keep the earliest matched txn per (society, expense); later duplicates lose the link
-- (they stay 'matched' as legacy unlinked rows and surface in the preflight report).
UPDATE `bank_transactions`
SET `matched_expense_id` = NULL
WHERE `matched_expense_id` IS NOT NULL
  AND `match_status` = 'matched'
  AND EXISTS (
    SELECT 1 FROM `bank_transactions` other
    WHERE other.society_id = `bank_transactions`.`society_id`
      AND other.matched_expense_id = `bank_transactions`.`matched_expense_id`
      AND other.match_status = 'matched'
      AND other.id != `bank_transactions`.`id`
      AND (
        COALESCE(other.matched_at, other.created_at) < COALESCE(`bank_transactions`.`matched_at`, `bank_transactions`.`created_at`)
        OR (
          COALESCE(other.matched_at, other.created_at) = COALESCE(`bank_transactions`.`matched_at`, `bank_transactions`.`created_at`)
          AND other.id < `bank_transactions`.`id`
        )
      )
  );
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `uq_bank_txn_matched_expense`
  ON `bank_transactions` (`society_id`, `matched_expense_id`)
  WHERE `matched_expense_id` IS NOT NULL AND `match_status` = 'matched';
--> statement-breakpoint
-- Backfill payments.bank_txn_date for legacy matched bank payments.
-- Validated: same society, exactly one matched bank txn for the payment (ambiguous = skip).
UPDATE `payments`
SET `bank_txn_date` = (
  SELECT bt.txn_date FROM `bank_transactions` bt
  WHERE bt.matched_payment_id = `payments`.`id`
    AND bt.match_status = 'matched'
    AND bt.society_id = `payments`.`society_id`
  LIMIT 1
)
WHERE `bank_txn_date` IS NULL
  AND (
    SELECT COUNT(*) FROM `bank_transactions` bt
    WHERE bt.matched_payment_id = `payments`.`id`
      AND bt.match_status = 'matched'
      AND bt.society_id = `payments`.`society_id`
  ) = 1;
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
