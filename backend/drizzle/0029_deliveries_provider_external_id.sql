-- IF NOT EXISTS: on a large table, build it first without blocking writes
-- (CREATE INDEX CONCURRENTLY, outside a transaction, as the migrator can't),
-- and this then does nothing. Check that build left it valid
-- (pg_index.indisvalid): a failed one stays, invalid, under this name.
CREATE INDEX IF NOT EXISTS "deliveries_provider_external_id_idx" ON "deliveries" USING btree ("provider","external_id");
