-- Must-fix round: debit unmatch prev-state, pending-debit applied marker,
-- legacy bank-charge/interest expense linking.
-- Apply AFTER 0025. Run scripts/preflight-migrations.mjs before migrating remote.

-- Remember expense status/paid_at from before a debit match so unmatch restores
-- exactly (a pre-paid expense must not be demoted to approved).
ALTER TABLE `bank_transactions` ADD `matched_expense_prev_status` text;
--> statement-breakpoint
ALTER TABLE `bank_transactions` ADD `matched_expense_prev_paid_at` text;
--> statement-breakpoint
-- Which period's bill generation consumed this adjustment's pending debit.
-- NULL = still pending (counts in snapshot arrears); set = already inside that
-- period's bill arrears (must not be counted again in snapshots).
ALTER TABLE `billing_adjustments` ADD `pending_debit_applied_period` text;
--> statement-breakpoint
-- Legacy bank-charge/interest auto-expenses were created without matched_expense_id.
-- Link only when the fingerprint matches exactly ONE expense and that expense is not
-- already matched to another txn. Ambiguous rows stay NULL and unmatch returns 409.
UPDATE `bank_transactions`
SET `matched_expense_id` = (
  SELECT e.id FROM `expenses` e
  WHERE e.society_id = `bank_transactions`.`society_id`
    AND e.category = CASE `bank_transactions`.`ignore_reason`
      WHEN 'bank_charge' THEN 'bank_charges' ELSE 'interest' END
    AND e.amount_paise = `bank_transactions`.`amount_paise`
    AND e.expense_date = `bank_transactions`.`txn_date`
    AND e.payment_mode = 'bank'
    AND e.status = 'paid'
    AND e.note = `bank_transactions`.`narration`
    AND e.title = CASE `bank_transactions`.`ignore_reason`
      WHEN 'bank_charge' THEN 'Bank Charges (' || `bank_transactions`.`txn_date` || ')'
      ELSE 'Bank Interest / Debit (' || `bank_transactions`.`txn_date` || ')' END
  LIMIT 1
)
WHERE `direction` = 'debit'
  AND `match_status` = 'matched'
  AND `matched_expense_id` IS NULL
  AND `ignore_reason` IN ('bank_charge', 'interest')
  AND (
    SELECT COUNT(*) FROM `expenses` e
    WHERE e.society_id = `bank_transactions`.`society_id`
      AND e.category = CASE `bank_transactions`.`ignore_reason`
        WHEN 'bank_charge' THEN 'bank_charges' ELSE 'interest' END
      AND e.amount_paise = `bank_transactions`.`amount_paise`
      AND e.expense_date = `bank_transactions`.`txn_date`
      AND e.payment_mode = 'bank'
      AND e.status = 'paid'
      AND e.note = `bank_transactions`.`narration`
      AND e.title = CASE `bank_transactions`.`ignore_reason`
        WHEN 'bank_charge' THEN 'Bank Charges (' || `bank_transactions`.`txn_date` || ')'
        ELSE 'Bank Interest / Debit (' || `bank_transactions`.`txn_date` || ')' END
      AND NOT EXISTS (
        SELECT 1 FROM `bank_transactions` other
        WHERE other.society_id = `bank_transactions`.`society_id`
          AND other.matched_expense_id = e.id
          AND other.match_status = 'matched'
      )
  ) = 1;
