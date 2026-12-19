CREATE TABLE "issue_shares" (
	"id" text PRIMARY KEY NOT NULL,
	"issue_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"include_reporter" boolean DEFAULT false NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "issue_shares_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "issue_shares" ADD CONSTRAINT "issue_shares_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_shares" ADD CONSTRAINT "issue_shares_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issue_shares_issue_id_idx" ON "issue_shares" USING btree ("issue_id");--> statement-breakpoint
CREATE UNIQUE INDEX "issue_shares_active_issue_idx" ON "issue_shares" USING btree ("issue_id") WHERE "issue_shares"."revoked_at" IS NULL;