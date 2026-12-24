ALTER TABLE `photos` ADD `kind` text DEFAULT 'photo' NOT NULL;--> statement-breakpoint
ALTER TABLE `photos` ADD `duration` real;--> statement-breakpoint
ALTER TABLE `photos` ADD `video_key` text;