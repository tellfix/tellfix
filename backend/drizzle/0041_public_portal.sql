ALTER TABLE "projects" ADD COLUMN "portal_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "portal_slug" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "portal_show_declined" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_portal_slug_unique" UNIQUE("portal_slug");--> statement-breakpoint
ALTER TABLE "features" ADD COLUMN "is_public" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE TABLE "feature_votes" (
	"id" text PRIMARY KEY NOT NULL,
	"feature_id" text NOT NULL,
	"project_id" text NOT NULL,
	"voter_hash" text NOT NULL,
	"voter_email" text,
	"shipped_email_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "feature_votes" ADD CONSTRAINT "feature_votes_feature_id_features_id_fk" FOREIGN KEY ("feature_id") REFERENCES "public"."features"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feature_votes" ADD CONSTRAINT "feature_votes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "feature_votes_feature_voter_uidx" ON "feature_votes" USING btree ("feature_id","voter_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "feature_votes_feature_email_uidx" ON "feature_votes" USING btree ("feature_id","voter_email") WHERE "feature_votes"."voter_email" is not null;--> statement-breakpoint
CREATE INDEX "feature_votes_project_id_idx" ON "feature_votes" USING btree ("project_id");
