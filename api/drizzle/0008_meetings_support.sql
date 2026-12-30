CREATE TABLE `meetings` (
	`id` text PRIMARY KEY NOT NULL,
	`society_id` text NOT NULL,
	`title` text NOT NULL,
	`meeting_type` text DEFAULT 'agm' NOT NULL,
	`meeting_date` text NOT NULL,
	`location` text DEFAULT 'Society Clubhouse' NOT NULL,
	`status` text DEFAULT 'scheduled' NOT NULL,
	`agenda` text DEFAULT '' NOT NULL,
	`minutes` text DEFAULT '' NOT NULL,
	`resolutions` text DEFAULT '' NOT NULL,
	`attendees_count` integer DEFAULT 0 NOT NULL,
	`attachment_key` text,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`society_id`) REFERENCES `societies`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_meetings_society_date` ON `meetings` (`society_id`,`meeting_date`);
--> statement-breakpoint
CREATE TABLE `support_tickets` (
	`id` text PRIMARY KEY NOT NULL,
	`society_id` text NOT NULL,
	`user_id` text NOT NULL,
	`subject` text NOT NULL,
	`message` text NOT NULL,
	`priority` text DEFAULT 'normal' NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`admin_reply` text,
	`replied_by` text,
	`replied_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`society_id`) REFERENCES `societies`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`replied_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_support_status_created` ON `support_tickets` (`status`,`created_at`);
