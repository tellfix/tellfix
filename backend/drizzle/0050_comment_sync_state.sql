CREATE TABLE "issue_comment_syncs" (
	"comment_id" text NOT NULL,
	"destination_id" text NOT NULL,
	"provider" text NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"error_code" text,
	"attempts" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_comment_syncs_comment_id_destination_id_pk" PRIMARY KEY("comment_id","destination_id")
);
--> statement-breakpoint
ALTER TABLE "issue_comment_syncs" ADD CONSTRAINT "issue_comment_syncs_comment_id_issue_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."issue_comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_comment_syncs" ADD CONSTRAINT "issue_comment_syncs_destination_id_project_destinations_id_fk" FOREIGN KEY ("destination_id") REFERENCES "public"."project_destinations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issue_comment_syncs_destination_idx" ON "issue_comment_syncs" USING btree ("destination_id");