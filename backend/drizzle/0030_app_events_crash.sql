ALTER TABLE "issues" ADD COLUMN "events_key" text;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "crash_key" text;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "crash" jsonb;