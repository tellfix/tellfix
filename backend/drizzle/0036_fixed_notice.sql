ALTER TABLE "projects" ADD COLUMN "show_fixed_notice" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "resolution_message" text;