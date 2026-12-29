CREATE TABLE "issue_comment_links" (
	"comment_id" text,
	"provider" text NOT NULL,
	"destination_id" text NOT NULL,
	"external_comment_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "issue_comments" ADD COLUMN "external_provider" text;--> statement-breakpoint
ALTER TABLE "issue_comments" ADD COLUMN "external_destination_id" text;--> statement-breakpoint
ALTER TABLE "issue_comments" ADD COLUMN "external_comment_id" text;--> statement-breakpoint
ALTER TABLE "issue_comments" ADD COLUMN "external_author_name" text;--> statement-breakpoint
ALTER TABLE "issue_comment_links" ADD CONSTRAINT "issue_comment_links_comment_id_issue_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."issue_comments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_comment_links" ADD CONSTRAINT "issue_comment_links_destination_id_project_destinations_id_fk" FOREIGN KEY ("destination_id") REFERENCES "public"."project_destinations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "issue_comment_links_provider_dest_external_id_idx" ON "issue_comment_links" USING btree ("provider","destination_id","external_comment_id");--> statement-breakpoint
CREATE INDEX "issue_comment_links_comment_idx" ON "issue_comment_links" USING btree ("comment_id");--> statement-breakpoint
CREATE INDEX "issue_comment_links_destination_idx" ON "issue_comment_links" USING btree ("destination_id");--> statement-breakpoint
ALTER TABLE "issue_comments" ADD CONSTRAINT "issue_comments_external_destination_id_project_destinations_id_fk" FOREIGN KEY ("external_destination_id") REFERENCES "public"."project_destinations"("id") ON DELETE set null ON UPDATE no action;