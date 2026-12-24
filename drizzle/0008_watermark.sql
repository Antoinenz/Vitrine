CREATE TABLE `watermarks` (
	`user_id` text PRIMARY KEY NOT NULL,
	`text` text DEFAULT '' NOT NULL,
	`image` blob NOT NULL,
	`position` text NOT NULL,
	`size` integer NOT NULL,
	`opacity` integer NOT NULL,
	`version` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `collections` ADD `watermark` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `photos` ADD `mark` text;