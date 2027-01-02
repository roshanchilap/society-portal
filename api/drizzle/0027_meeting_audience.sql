-- Meeting audience control + invitees/RSVP/seen tracking
ALTER TABLE `meetings` ADD `audience` text NOT NULL DEFAULT 'all';
--> statement-breakpoint
ALTER TABLE `meetings` ADD `publish_minutes_to_all` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `meeting_invitees` (
	`id` text PRIMARY KEY NOT NULL,
	`meeting_id` text NOT NULL,
	`user_id` text NOT NULL,
	`society_id` text NOT NULL,
	`rsvp_status` text,
	`seen_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`meeting_id`) REFERENCES `meetings`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`society_id`) REFERENCES `societies`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `uq_meeting_invitees_meeting_user`
	ON `meeting_invitees` (`meeting_id`, `user_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_meeting_invitees_society_user`
	ON `meeting_invitees` (`society_id`, `user_id`);
