ALTER TABLE "project_destinations" ADD COLUMN "failure_streak" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "project_destinations" ADD COLUMN "auto_paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "project_destinations" ADD COLUMN "auto_paused_failures" integer;--> statement-breakpoint
ALTER TABLE "project_destinations" ADD COLUMN "auto_paused_error" text;--> statement-breakpoint
ALTER TABLE "project_destinations" ADD COLUMN "failure_alert_at" timestamp with time zone;