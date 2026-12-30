ALTER TABLE `flats` ADD `advance_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `users` ADD `totp_backup_codes_json` text;
--> statement-breakpoint
CREATE TABLE `bank_imports` (
	`id` text PRIMARY KEY NOT NULL,
	`society_id` text NOT NULL,
	`uploaded_by` text NOT NULL,
	`file_name` text NOT NULL,
	`period_from` text NOT NULL,
	`period_to` text NOT NULL,
	`rows_total` integer DEFAULT 0 NOT NULL,
	`rows_new` integer DEFAULT 0 NOT NULL,
	`rows_duplicate` integer DEFAULT 0 NOT NULL,
	`rows_matched` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'applied' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`society_id`) REFERENCES `societies`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`uploaded_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_bank_imports_society` ON `bank_imports` (`society_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE `bank_transactions` (
	`id` text PRIMARY KEY NOT NULL,
	`society_id` text NOT NULL,
	`import_id` text NOT NULL,
	`txn_date` text NOT NULL,
	`amount_paise` integer NOT NULL,
	`direction` text DEFAULT 'credit' NOT NULL,
	`narration` text NOT NULL,
	`utr` text,
	`payer_key` text,
	`line_hash` text NOT NULL,
	`match_status` text DEFAULT 'unmatched' NOT NULL,
	`match_confidence` text DEFAULT 'none' NOT NULL,
	`suggested_flat_id` text,
	`suggested_payment_id` text,
	`candidate_flats_json` text,
	`matched_flat_id` text,
	`matched_payment_id` text,
	`ignore_reason` text,
	`matched_by` text,
	`matched_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`society_id`) REFERENCES `societies`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`import_id`) REFERENCES `bank_imports`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`suggested_flat_id`) REFERENCES `flats`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`suggested_payment_id`) REFERENCES `payments`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`matched_flat_id`) REFERENCES `flats`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`matched_payment_id`) REFERENCES `payments`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`matched_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_bank_txn_hash` ON `bank_transactions` (`society_id`,`line_hash`);
--> statement-breakpoint
CREATE INDEX `idx_bank_txn_import` ON `bank_transactions` (`society_id`,`import_id`);
--> statement-breakpoint
CREATE INDEX `idx_bank_txn_status` ON `bank_transactions` (`society_id`,`match_status`);
--> statement-breakpoint
CREATE TABLE `payer_mappings` (
	`id` text PRIMARY KEY NOT NULL,
	`society_id` text NOT NULL,
	`payer_key` text NOT NULL,
	`flat_id` text NOT NULL,
	`confirmed_count` integer DEFAULT 1 NOT NULL,
	`last_seen_at` text NOT NULL,
	FOREIGN KEY (`society_id`) REFERENCES `societies`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`flat_id`) REFERENCES `flats`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_payer_mapping` ON `payer_mappings` (`society_id`,`payer_key`);
