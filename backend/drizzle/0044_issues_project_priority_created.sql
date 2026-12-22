-- IF NOT EXISTS: on a large table, build it first without blocking writes
-- (CREATE INDEX CONCURRENTLY, outside a transaction, as the migrator can't),
-- and this then does nothing.
CREATE INDEX IF NOT EXISTS "issues_project_priority_created_idx" ON "issues" USING btree ("project_id",(case "priority" when 'urgent' then 4 when 'high' then 3 when 'medium' then 2 when 'low' then 1 else 0 end),"created_at","id");