-- Support shared/multi-flat payers in payer_mappings
DROP INDEX IF EXISTS `uq_payer_mapping`;
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_payer_mapping_flat` ON `payer_mappings` (`society_id`, `payer_key`, `flat_id`);
--> statement-breakpoint
-- Enforce unique active UTR per society on submitted/verified payments
CREATE UNIQUE INDEX IF NOT EXISTS `uq_payments_active_utr`
  ON `payments` (`society_id`, lower(trim(`utr`)))
  WHERE `utr` IS NOT NULL AND trim(`utr`) != '' AND `status` IN ('submitted', 'verified');
--> statement-breakpoint
-- Enforce unique matched UTR per society on bank_transactions
CREATE UNIQUE INDEX IF NOT EXISTS `uq_bank_txn_matched_utr`
  ON `bank_transactions` (`society_id`, lower(trim(`utr`)))
  WHERE `utr` IS NOT NULL AND trim(`utr`) != '' AND `match_status` = 'matched';
