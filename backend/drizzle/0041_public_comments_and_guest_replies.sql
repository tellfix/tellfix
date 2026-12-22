ALTER TABLE "issue_shares" ADD COLUMN "allow_guest_comments" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "issue_comments" ADD COLUMN "guest_name" text;--> statement-breakpoint
ALTER TABLE "issue_comments" ADD COLUMN "guest_email" text;--> statement-breakpoint
ALTER TABLE "issue_comments" ADD COLUMN "visibility" text DEFAULT 'internal' NOT NULL;