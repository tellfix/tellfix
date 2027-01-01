ALTER TABLE "projects" ADD COLUMN "widget_locale" text DEFAULT 'en' NOT NULL;
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "widget_copy" jsonb DEFAULT '{}'::jsonb NOT NULL;
