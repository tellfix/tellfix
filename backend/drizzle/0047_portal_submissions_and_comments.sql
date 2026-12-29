CREATE TABLE "feature_comments" (
	"id" text PRIMARY KEY NOT NULL,
	"feature_id" text NOT NULL,
	"project_id" text NOT NULL,
	"author_id" text,
	"guest_name" text,
	"guest_email" text,
	"parent_comment_id" text,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "portal_allow_submissions" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "portal_allow_comments" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "feature_comments" ADD CONSTRAINT "feature_comments_feature_id_features_id_fk" FOREIGN KEY ("feature_id") REFERENCES "public"."features"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feature_comments" ADD CONSTRAINT "feature_comments_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feature_comments" ADD CONSTRAINT "feature_comments_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feature_comments" ADD CONSTRAINT "feature_comments_parent_comment_id_feature_comments_id_fk" FOREIGN KEY ("parent_comment_id") REFERENCES "public"."feature_comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "feature_comments_feature_created_idx" ON "feature_comments" USING btree ("feature_id","created_at");--> statement-breakpoint
CREATE INDEX "feature_comments_parent_idx" ON "feature_comments" USING btree ("parent_comment_id");--> statement-breakpoint
CREATE INDEX "feature_comments_project_id_idx" ON "feature_comments" USING btree ("project_id");
