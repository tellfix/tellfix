ALTER TABLE "projects" ADD COLUMN "widget_color" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "widget_launcher_style" text DEFAULT 'circle' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "widget_launcher_label" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "widget_logo_key" text;
