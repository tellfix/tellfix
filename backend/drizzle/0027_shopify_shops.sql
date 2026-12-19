CREATE TABLE "shopify_shops" (
	"shop" text PRIMARY KEY NOT NULL,
	"credentials" text,
	"scopes" text DEFAULT '' NOT NULL,
	"token_hash" text,
	"project_id" text,
	"installed_at" timestamp with time zone NOT NULL,
	"uninstalled_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "shopify_shops" ADD CONSTRAINT "shopify_shops_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "shopify_shops_project_id_idx" ON "shopify_shops" USING btree ("project_id");