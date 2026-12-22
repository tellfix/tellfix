-- IF NOT EXISTS: on a large table, build it first without blocking writes
-- (CREATE INDEX CONCURRENTLY, outside a transaction, as the migrator can't),
-- and this then does nothing. Check that build left it valid
-- (pg_index.indisvalid): a failed one stays, invalid, under this name.
--
-- In the order a delete cascades (connection, destination, delivery), so one
-- running at the same time waits for this or is waited for, never deadlocks.
CREATE INDEX IF NOT EXISTS "projects_team_id_idx" ON "projects" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "integration_connections_provider_idx" ON "integration_connections" USING btree ("provider");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "project_destinations_connection_id_idx" ON "project_destinations" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "deliveries_provider_external_url_idx" ON "deliveries" USING btree ("provider","external_url");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "deliveries_destination_id_idx" ON "deliveries" USING btree ("destination_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "webhook_events_received_at_idx" ON "webhook_events" USING btree ("received_at");
