import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

// The backend suite's test database is named after the migrations it was built
// from: tellfix_test_<hash of backend/drizzle>. Checkouts on one machine with
// different migrations (branches, worktrees) then never share a schema, and a
// checkout whose migrations change gets a fresh database instead of one an
// older migration set left behind. Each such database carries a comment with
// its hash and when a run last used it, so ones no run has used for a while
// can be dropped (dropStaleTestDatabases).

export const MIGRATIONS_FOLDER = join(import.meta.dirname, "../drizzle");

/** How long a per-migrations database may go unused before a run drops it. */
export const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

const HASH_LENGTH = 12;
/** Postgres cuts identifiers to 63 bytes without a word, so a longer name
 *  would quietly become another database's. */
const MAX_NAME_BYTES = 63;
/** Room kept for the workers' `_w<id>` copies (worker-db.ts). */
const WORKER_SUFFIX = "_w999";
const COMMENT = /^tellfix-test migrations=([0-9a-f]+) used=(\S+)$/;

/** A short hash of what drizzle applies: the journal and every .sql file. */
export function migrationsHash(folder: string): string {
  const hash = createHash("sha256");
  const files = [
    "meta/_journal.json",
    ...readdirSync(folder)
      .filter((f) => f.endsWith(".sql"))
      .sort(),
  ];
  for (const file of files) {
    // CRLF and LF checkouts of one migration set share a hash.
    const text = readFileSync(join(folder, file), "utf8").replaceAll("\r\n", "\n");
    hash.update(`${file}\0`).update(text).update("\0");
  }
  return hash.digest("hex").slice(0, HASH_LENGTH);
}

/** `url` with `_<hash>` appended to its database name. */
export function perMigrationsUrl(url: string, hash: string): string {
  const out = new URL(url);
  out.pathname = `${out.pathname}_${hash}`;
  return out.toString();
}

function databaseName(url: string): string {
  return new URL(url).pathname.slice(1);
}

/** Throws unless `url` is a test database the suite may build and copy: not
 *  on Neon, where production lives, and short enough that its workers'
 *  `_w<id>` copies keep distinct names. */
export function checkTestDatabaseUrl(url: string): void {
  const { hostname } = new URL(url);
  if (/(^|\.)neon\.(tech|build)$/.test(hostname)) {
    throw new Error(`backend tests refuse to run on Neon (${hostname}): point .env.test at a local Postgres`);
  }
  const name = databaseName(url);
  if (Buffer.byteLength(name + WORKER_SUFFIX) > MAX_NAME_BYTES) {
    throw new Error(
      `test database name ${name} is too long: with a worker's ${WORKER_SUFFIX} it must fit Postgres's ${MAX_NAME_BYTES} bytes`,
    );
  }
}

/** A session lock on the admin connection, one per database name, so two runs
 *  starting at once never create, stamp, migrate or drop one database together. */
function lockKey(name: string): string {
  return `tellfix-test:${name}`;
}

function adminClient(url: string) {
  const adminUrl = new URL(url);
  adminUrl.pathname = "/postgres";
  return postgres(adminUrl.toString(), { max: 1, onnotice: () => {} });
}

function quoted(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/** Create `url`'s database if it is missing, drop the workers' copies of an
 *  older one (each worker copies it afresh, worker-db.ts), migrate it, and,
 *  given the migrations' hash, stamp it as used now. */
export async function prepareTestDatabase(
  url: string,
  { migrationsFolder = MIGRATIONS_FOLDER, hash }: { migrationsFolder?: string; hash?: string } = {},
): Promise<void> {
  checkTestDatabaseUrl(url);
  const name = databaseName(url);
  const admin = adminClient(url);
  // Held until the migrations are in: another run of the same migrations waits
  // here, then finds the database built.
  await admin`select pg_advisory_lock(hashtext(${lockKey(name)}))`;
  try {
    const exists = await admin`select 1 from pg_database where datname = ${name}`;
    if (exists.length === 0) {
      try {
        await admin.unsafe(`create database ${quoted(name)}`);
      } catch (err) {
        // Another process created it first (42P04, or 23505 when the two
        // inserts into pg_database race).
        const code = (err as { code?: string }).code;
        if (code !== "42P04" && code !== "23505") throw err;
      }
    }
    const copies = await admin<{ datname: string }[]>`
      select datname from pg_database where datname like ${`${name.replaceAll("_", "\\_")}\\_w%`}`;
    for (const { datname } of copies) await admin.unsafe(`drop database ${quoted(datname)} with (force)`);
    if (hash) {
      const comment = `tellfix-test migrations=${hash} used=${new Date().toISOString()}`;
      await admin.unsafe(`comment on database ${quoted(name)} is '${comment}'`);
    }
    const client = postgres(url, { max: 1, onnotice: () => {} });
    try {
      await migrate(drizzle(client), { migrationsFolder });
    } finally {
      await client.end();
    }
  } finally {
    // Ending the session releases the lock.
    await admin.end();
  }
}

/** Drop the per-migrations databases built from `baseUrl` (and their workers'
 *  copies) that no run has used for `staleAfterMs`, except `keep`. Only ones
 *  this role owns, named `<base>_<hash>`, carrying the comment
 *  prepareTestDatabase writes, and with nobody connected: anything else is
 *  left alone. Returns the names dropped. */
export async function dropStaleTestDatabases(
  baseUrl: string,
  { keep, staleAfterMs = STALE_AFTER_MS, now = new Date() }: { keep?: string; staleAfterMs?: number; now?: Date } = {},
): Promise<string[]> {
  const base = databaseName(baseUrl);
  if (!/^[a-z0-9_]+$/.test(base)) return [];
  const own = new RegExp(`^${base}_[0-9a-f]{${HASH_LENGTH}}$`);
  const admin = adminClient(baseUrl);
  const dropped: string[] = [];
  try {
    const rows = await admin<{ datname: string; comment: string | null }[]>`
      select datname, shobj_description(oid, 'pg_database') as comment
      from pg_database
      where datdba = (select oid from pg_roles where rolname = current_user)
        and datname like ${`${base.replaceAll("_", "\\_")}\\_%`}`;
    const stale = (comment: string | null | undefined) => {
      const used = Date.parse(comment?.match(COMMENT)?.[2] ?? "");
      return !Number.isNaN(used) && now.getTime() - used >= staleAfterMs;
    };
    for (const { datname, comment } of rows) {
      if (datname === keep || !own.test(datname) || !stale(comment)) continue;
      // A run preparing it right now holds its lock: leave it to that run.
      const [lock] = await admin<{ locked: boolean }[]>`
        select pg_try_advisory_lock(hashtext(${lockKey(datname)})) as locked`;
      if (!lock?.locked) continue;
      try {
        // A run may have stamped it between the listing and the lock.
        const [current] = await admin<{ comment: string | null }[]>`
          select shobj_description(oid, 'pg_database') as comment from pg_database where datname = ${datname}`;
        if (!current || !stale(current.comment)) continue;
        const copies = rows.filter((r) => new RegExp(`^${datname}_w\\d+$`).test(r.datname));
        for (const copy of copies) await admin.unsafe(`drop database ${quoted(copy.datname)}`);
        await admin.unsafe(`drop database ${quoted(datname)}`);
        dropped.push(datname);
      } catch (err) {
        // 55006: someone is connected, so a run may be using it after all.
        if ((err as { code?: string }).code !== "55006") throw err;
      } finally {
        await admin`select pg_advisory_unlock(hashtext(${lockKey(datname)}))`;
      }
    }
  } finally {
    await admin.end();
  }
  return dropped;
}
