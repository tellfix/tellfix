-- IF NOT EXISTS: on a large table, build it first without blocking writes
-- (CREATE INDEX CONCURRENTLY, outside a transaction, as the migrator can't),
-- and this then does nothing. Check that build left it valid
-- (pg_index.indisvalid): a failed one stays, invalid, under this name.
CREATE INDEX IF NOT EXISTS "projects_team_id_idx" ON "projects" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "issues_created_at_idx" ON "issues" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "webhook_events_received_at_idx" ON "webhook_events" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "deliveries_provider_external_url_idx" ON "deliveries" USING btree ("provider","external_url");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "integration_connections_provider_idx" ON "integration_connections" USING btree ("provider");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "project_destinations_connection_id_idx" ON "project_destinations" USING btree ("connection_id");