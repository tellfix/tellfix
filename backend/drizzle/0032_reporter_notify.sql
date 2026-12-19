CREATE TABLE "reporter_opt_outs" (
	"project_id" text NOT NULL,
	"email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reporter_opt_outs_project_id_email_pk" PRIMARY KEY("project_id","email")
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "reporter_notify" jsonb DEFAULT '{"email":false,"widget":false,"message":null}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "reporter_opt_outs" ADD CONSTRAINT "reporter_opt_outs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;