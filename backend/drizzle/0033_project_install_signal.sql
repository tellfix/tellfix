ALTER TABLE "projects" ADD COLUMN "install_ok_origin" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "install_ok_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "install_blocked_origin" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "install_blocked_at" timestamp with time zone;