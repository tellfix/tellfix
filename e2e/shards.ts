import { readdirSync, readFileSync } from "node:fs";
import { basename } from "node:path";

// CI splits the browser tests over several machines, each with its own
// Postgres and servers (the e2e job in .github/workflows/ci.yml sets
// E2E_SHARD=2/4). Without it every file runs, as on your own machine.

/** Seconds each file took on CI, one test at a time: only for balance. A file
 *  missing here still runs, counted as an average one. */
const SECONDS = JSON.parse(readFileSync(new URL("spec-seconds.json", import.meta.url), "utf8")) as Record<
  string,
  number
>;

/** Every spec file in tests/. */
export function specFiles(): string[] {
  return readdirSync(new URL("tests/", import.meta.url))
    .filter((file) => file.endsWith(".spec.ts"))
    .toSorted();
}

/** Splits `files` into `total` groups that take about as long as each other:
 *  the slowest file first, each to the group with the least so far. */
export function splitFiles(files: string[], total: number, seconds: Record<string, number> = SECONDS): string[][] {
  const known = Object.values(seconds);
  const average = known.length === 0 ? 1 : known.reduce((sum, s) => sum + s, 0) / known.length;
  const cost = (file: string) => seconds[file] ?? average;
  const shards = Array.from({ length: total }, () => ({ files: [] as string[], seconds: 0 }));
  for (const file of files.toSorted((a, b) => cost(b) - cost(a) || (a < b ? -1 : 1))) {
    const least = shards.reduce((min, shard) => (shard.seconds < min.seconds ? shard : min));
    least.files.push(file);
    least.seconds += cost(file);
  }
  return shards.map((shard) => shard.files.toSorted());
}

/** The files E2E_SHARD ("2/4") names, or all of them when it isn't set. */
export function shardFiles(shard: string | undefined, files = specFiles()): string[] {
  if (shard === undefined || shard === "") return files;
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(shard);
  const [index, total] = [Number(match?.[1]), Number(match?.[2])];
  const mine = match && index <= total ? splitFiles(files, total)[index - 1] : undefined;
  if (mine === undefined || mine.length === 0) throw new Error(`E2E_SHARD=${shard} names no spec files`);
  return mine;
}

/** The `expected` files none of whose tests ran, given the paths of those that did. */
export function filesNotRun(expected: string[], ran: Iterable<string>): string[] {
  const done = new Set([...ran].map((path) => basename(path)));
  return expected.filter((file) => !done.has(file));
}
