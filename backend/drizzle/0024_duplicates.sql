ALTER TABLE "projects" ADD COLUMN "ai_key" text;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "duplicate_of" text;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "embedding" jsonb;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_duplicate_of_issues_id_fk" FOREIGN KEY ("duplicate_of") REFERENCES "public"."issues"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- IF NOT EXISTS: on a large table, build it first without blocking writes
-- (CREATE INDEX CONCURRENTLY), and this then does nothing.
CREATE INDEX IF NOT EXISTS "issues_duplicate_of_idx" ON "issues" USING btree ("duplicate_of");
