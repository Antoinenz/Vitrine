ALTER TABLE `photos` ADD `copy_key` text;--> statement-breakpoint
ALTER TABLE `photos` ADD `copy_tries` integer DEFAULT 0 NOT NULL;