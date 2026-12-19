-- Several webhooks per project (#277): a project keeps one destination per
-- tracker, but one per endpoint (connection) for webhooks. Run in the
-- migrator's transaction, so the old index is never missing while writes go on.
DROP INDEX "project_destinations_project_provider_key";--> statement-breakpoint
CREATE UNIQUE INDEX "project_destinations_project_webhook_key" ON "project_destinations" USING btree ("project_id","connection_id") WHERE "project_destinations"."provider" = 'webhook';--> statement-breakpoint
CREATE UNIQUE INDEX "project_destinations_project_provider_key" ON "project_destinations" USING btree ("project_id","provider") WHERE "project_destinations"."provider" <> 'webhook';