ALTER TABLE "issues" ADD COLUMN "import_source" text;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "import_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "issues_project_import_idx" ON "issues" USING btree ("project_id","import_source","import_id");