import postgres from "postgres";

import { TEST_STORE, testEnv, workerDatabaseUrl } from "./env.ts";

// Runs first in every test file (setupFiles), before anything imports
// src/env.ts: points this worker at its own database, a copy of the migrated
// template global-setup.ts made. Workers run files side by side, so each needs
// a database no other worker truncates under it.

/** Copies the template into `url`'s database, unless an earlier file did. */
async function ensureWorkerDatabase(url: string): Promise<void> {
  const name = new URL(url).pathname.slice(1);
  const template = new URL(testEnv.DATABASE_URL ?? "").pathname.slice(1);
  const adminUrl = new URL(url);
  adminUrl.pathname = "/postgres";
  const admin = postgres(adminUrl.toString(), { max: 1, onnotice: () => {} });
  const exists = async () => (await admin`select 1 from pg_database where datname = ${name}`).length > 0;
  try {
    if (await exists()) return;
    // One copy at a time: Postgres refuses to copy a template another
    // session is copying too.
    await admin`select pg_advisory_lock(7477)`;
    try {
      if (!(await exists())) await admin.unsafe(`create database "${name}" template "${template}"`);
    } finally {
      await admin`select pg_advisory_unlock(7477)`;
    }
  } finally {
    await admin.end();
  }
}

if (TEST_STORE === "postgres") {
  const url = workerDatabaseUrl();
  await ensureWorkerDatabase(url);
  process.env.DATABASE_URL = url;
}
