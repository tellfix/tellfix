ALTER TABLE "projects" ADD COLUMN "last_install_origin" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "last_install_outcome" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "last_install_seen_at" timestamp with time zone;