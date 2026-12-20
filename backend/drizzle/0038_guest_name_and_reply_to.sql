ALTER TABLE "projects" ADD COLUMN "name_capture" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "reply_to_email" text;