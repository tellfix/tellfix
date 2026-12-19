# @tellfix/backend

The Tellfix API: Hono on Node, Azure Functions or Cloudflare Workers, over
Postgres (Drizzle, migrations in `drizzle/`) or Convex.

## Testing

`pnpm -F @tellfix/backend test` runs the integration suite against a local
Postgres whose role can create databases (defaults in `.env.test.example`; copy
it to `.env.test` to change them).

Each checkout gets a test database named after its migrations,
`tellfix_test_<hash of drizzle/>`, so branches and worktrees with different
migrations never share a schema, and editing a migration starts a fresh one.
Each test worker runs on its own copy of it (`_w1`, `_w2`, ...). A run drops
the per-migrations databases no run has used for a week; to drop the unused
ones now, `psql -d postgres -c '\l tellfix_test_*'` lists them and
`dropdb <name>` removes one. `TEST_DATABASE_PER_MIGRATIONS=false` in
`.env.test` uses `DATABASE_URL`'s database exactly as given instead.
Runs that start together wait for one another to build the database. The suite
refuses a Neon host, and a database name too long for Postgres to keep the
workers' copies apart.
