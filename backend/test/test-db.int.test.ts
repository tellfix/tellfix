import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";

import { MIGRATIONS_HASH, TEST_DATABASE_BASE_URL, TEST_STORE } from "./env.ts";
import {
  MIGRATIONS_FOLDER,
  checkTestDatabaseUrl,
  dropStaleTestDatabases,
  migrationsHash,
  perMigrationsUrl,
  prepareTestDatabase,
} from "./test-db.ts";

// Two checkouts whose migrations differ must not share a test database: one
// branch's migration dropping a unique index used to break another's
// ON CONFLICT. Here two migration sets are built side by side from one base.

const dirs: string[] = [];

// Dropping a database waits for every backend on the server to let go of its
// files, which beside the rest of the suite can take tens of seconds.
const DROPS = 120_000;

/** A drizzle migrations folder whose one migration is `sql`. */
function migrations(sql: string, eol = "\n"): string {
  const dir = mkdtempSync(join(tmpdir(), "tellfix-test-db-"));
  dirs.push(dir);
  mkdirSync(join(dir, "meta"));
  const tag = "0000_probe";
  writeFileSync(join(dir, `${tag}.sql`), sql.replaceAll("\n", eol));
  writeFileSync(
    join(dir, "meta/_journal.json"),
    JSON.stringify({
      version: "7",
      dialect: "postgresql",
      entries: [{ idx: 0, version: "7", when: 1, tag, breakpoints: true }],
    }),
  );
  return dir;
}

const table = `create table probe (k text not null);`;
const withIndex = migrations(`${table}\n--> statement-breakpoint\ncreate unique index probe_k on probe (k);`);
const withoutIndex = migrations(table);

// A base of its own, so this file never touches the suite's databases.
const base = new URL(TEST_DATABASE_BASE_URL);
base.pathname = `/tellfix_testdb_${randomBytes(3).toString("hex")}`;
const baseUrl = base.toString();
const admin = (() => {
  const url = new URL(baseUrl);
  url.pathname = "/postgres";
  return postgres(url.toString(), { max: 1, onnotice: () => {} });
})();

async function names(): Promise<string[]> {
  const rows = await admin<{ datname: string }[]>`
    select datname from pg_database where datname like ${`${base.pathname.slice(1)}%`} order by datname`;
  return rows.map((r) => r.datname).sort();
}

afterAll(async () => {
  for (const name of await names()) await admin.unsafe(`drop database "${name}" with (force)`);
  await admin.end();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
}, DROPS);

describe.skipIf(TEST_STORE !== "postgres")("per-migrations test database", () => {
  it("names this checkout's database after its migrations", () => {
    expect(MIGRATIONS_HASH).toBe(migrationsHash(MIGRATIONS_FOLDER));
    expect(MIGRATIONS_HASH).toMatch(/^[0-9a-f]{12}$/);
    expect(migrationsHash(withIndex)).not.toBe(migrationsHash(withoutIndex));
    // A Windows checkout's CRLF files are the same migrations.
    const crlf = migrations(`${table}\n--> statement-breakpoint\ncreate unique index probe_k on probe (k);`, "\r\n");
    expect(migrationsHash(crlf)).toBe(migrationsHash(withIndex));
  });

  it("refuses Neon and names Postgres would cut short", () => {
    expect(() => checkTestDatabaseUrl("postgres://u:p@ep-x-123.eu-central-1.aws.neon.tech/neondb_test")).toThrow(
      /Neon/,
    );
    expect(() => checkTestDatabaseUrl(`postgres://u:p@localhost/${"t".repeat(59)}`)).toThrow(/too long/);
    expect(() => checkTestDatabaseUrl(`postgres://u:p@localhost/${"t".repeat(25)}_0123456789ab`)).not.toThrow();
  });

  it(
    "builds one database once when two runs start together",
    async () => {
      const url = perMigrationsUrl(baseUrl, "c0ffee000000");
      const hash = migrationsHash(withIndex);
      await Promise.all([1, 2, 3].map(() => prepareTestDatabase(url, { migrationsFolder: withIndex, hash })));
      const db = postgres(url, { max: 1, onnotice: () => {} });
      try {
        const applied = await db`select count(*)::int as n from drizzle.__drizzle_migrations`;
        expect(applied[0]?.n).toBe(1);
      } finally {
        await db.end();
        await admin.unsafe(`drop database "${new URL(url).pathname.slice(1)}"`);
      }
    },
    DROPS,
  );

  it("gives two migration sets their own databases, each with its own schema", async () => {
    const urls = [withIndex, withoutIndex].map((dir) => perMigrationsUrl(baseUrl, migrationsHash(dir)));
    expect(urls[0]).not.toBe(urls[1]);
    // Each set, then the first again: the second must not have changed it.
    for (const [i, dir] of [withIndex, withoutIndex, withIndex].entries()) {
      await prepareTestDatabase(urls[i % 2]!, { migrationsFolder: dir, hash: migrationsHash(dir) });
    }

    const upsert = async (url: string) => {
      const db = postgres(url, { max: 1, onnotice: () => {} });
      try {
        await db`insert into probe (k) values ('a') on conflict (k) do nothing`;
      } finally {
        await db.end();
      }
    };
    await expect(upsert(urls[0]!)).resolves.toBeUndefined();
    await expect(upsert(urls[1]!)).rejects.toThrow(/no unique or exclusion constraint/);
  });

  it(
    "drops only stale per-migrations databases it made",
    async () => {
      const fresh = perMigrationsUrl(baseUrl, migrationsHash(withIndex));
      const stale = perMigrationsUrl(baseUrl, migrationsHash(withoutIndex));
      await prepareTestDatabase(fresh, { migrationsFolder: withIndex, hash: migrationsHash(withIndex) });
      await prepareTestDatabase(stale, { migrationsFolder: withoutIndex, hash: migrationsHash(withoutIndex) });
      const staleName = new URL(stale).pathname.slice(1);
      await admin.unsafe(`create database "${staleName}_w1" template "${staleName}"`);
      await admin.unsafe(
        `comment on database "${staleName}" is 'tellfix-test migrations=000000000000 used=2000-01-01T00:00:00.000Z'`,
      );
      // Hash-shaped but never stamped, and stamped but not hash-shaped: not ours.
      const b = base.pathname.slice(1);
      await admin.unsafe(`create database "${b}_0123456789ab"`);
      await admin.unsafe(`create database "${b}_kept"`);
      await admin.unsafe(
        `comment on database "${b}_kept" is 'tellfix-test migrations=000000000000 used=2000-01-01T00:00:00.000Z'`,
      );

      const dropped = await dropStaleTestDatabases(baseUrl);
      expect(dropped).toEqual([staleName]);
      expect(await names()).toEqual([`${b}_0123456789ab`, new URL(fresh).pathname.slice(1), `${b}_kept`].sort());

      // A stale database someone is connected to stays.
      const busy = `${b}_${"f".repeat(12)}`;
      await admin.unsafe(`create database "${busy}"`);
      await admin.unsafe(
        `comment on database "${busy}" is 'tellfix-test migrations=000000000000 used=2000-01-01T00:00:00.000Z'`,
      );
      const busyUrl = new URL(baseUrl);
      busyUrl.pathname = `/${busy}`;
      const conn = postgres(busyUrl.toString(), { max: 1 });
      await conn`select 1`;
      try {
        expect(await dropStaleTestDatabases(baseUrl)).toEqual([]);
        expect(await names()).toContain(busy);
      } finally {
        await conn.end();
      }
      // Postgres also waits up to 5s for others to leave before refusing a drop.
    },
    DROPS,
  );
});
