CREATE TABLE `invites` (
	`id` text PRIMARY KEY NOT NULL,
	`role` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
ALTER TABLE `users` ADD `role` text DEFAULT 'editor' NOT NULL;--> statement-breakpoint
UPDATE `users` SET `role` = 'owner' WHERE `id` = (SELECT `id` FROM `users` ORDER BY `created_at` LIMIT 1);--> statement-breakpoint
CREATE UNIQUE INDEX `users_one_owner_idx` ON `users` (`role`) WHERE "users"."role" = 'owner';