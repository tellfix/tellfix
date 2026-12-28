// Prunes superseded BuildKit GitHub Actions cache entries on main so Docker
// builds don't saturate the shared 10 GiB cache quota used by node_modules,
// Playwright, Bun, and Composer caches.
//
// Keeps the latest KEEP_RUNS `index-docker-*` entries per scope and deletes
// older index entries plus `buildkit-blob-*` entries that have not been
// accessed since before the oldest retained index entry (minus a safety margin).
import { pathToFileURL } from "node:url";

const INDEX_SCOPE_RE = /^(index-docker-[^-]+)-/;
const BLOB_PREFIX = "buildkit-blob-";
const DEFAULT_KEEP_RUNS = 3;
const DEFAULT_SAFETY_MARGIN_MS = 15 * 60 * 1000;

/** @typedef {{ id: number, key: string, ref?: string, created_at: string, last_accessed_at: string, size_in_bytes?: number }} CacheEntry */

/**
 * Selects superseded BuildKit `index-docker-*` and unreferenced `buildkit-blob-*`
 * cache entries to delete. Never selects non-BuildKit caches.
 * @param {readonly CacheEntry[]} caches
 * @param {{ keepRuns?: number, safetyMarginMs?: number }} [options]
 * @returns {{ indexes: CacheEntry[], blobs: CacheEntry[], toDelete: CacheEntry[] }}
 */
export function selectCachesToPrune(caches, options = {}) {
  const keepRuns = options.keepRuns ?? DEFAULT_KEEP_RUNS;
  const safetyMarginMs = options.safetyMarginMs ?? DEFAULT_SAFETY_MARGIN_MS;

  /** @type {Map<string, CacheEntry[]>} */
  const byScope = new Map();
  /** @type {CacheEntry[]} */
  const blobEntries = [];

  for (const entry of caches) {
    const scopeMatch = INDEX_SCOPE_RE.exec(entry.key);
    if (scopeMatch?.[1]) {
      const scope = scopeMatch[1];
      const list = byScope.get(scope) ?? [];
      list.push(entry);
      byScope.set(scope, list);
    } else if (entry.key.startsWith(BLOB_PREFIX)) {
      blobEntries.push(entry);
    }
  }

  /** @type {CacheEntry[]} */
  const indexes = [];
  let oldestKeptMs = Number.POSITIVE_INFINITY;

  for (const entries of byScope.values()) {
    const sorted = [...entries].sort((a, b) => {
      const diff = Date.parse(b.created_at) - Date.parse(a.created_at);
      return diff !== 0 ? diff : b.id - a.id;
    });
    const kept = sorted.slice(0, keepRuns);
    const superseded = sorted.slice(keepRuns);
    indexes.push(...superseded);
    for (const entry of kept) {
      const createdMs = Date.parse(entry.created_at);
      if (Number.isFinite(createdMs) && createdMs < oldestKeptMs) {
        oldestKeptMs = createdMs;
      }
    }
  }

  // Only prune unreferenced blobs once at least one index entry has been superseded,
  // using the oldest retained index's creation time minus a safety margin so hot
  // blobs (like the cached pnpm install layer) are preserved via last_accessed_at.
  /** @type {CacheEntry[]} */
  const blobs = [];
  if (indexes.length > 0 && Number.isFinite(oldestKeptMs)) {
    const cutoffMs = oldestKeptMs - safetyMarginMs;
    for (const entry of blobEntries) {
      const accessedMs = Date.parse(entry.last_accessed_at);
      if (Number.isFinite(accessedMs) && accessedMs < cutoffMs) {
        blobs.push(entry);
      }
    }
  }

  return { indexes, blobs, toDelete: [...indexes, ...blobs] };
}

/**
 * Lists all GitHub Actions caches for a repository and ref.
 * @param {string} repository
 * @param {string} token
 * @param {string} ref
 * @returns {Promise<CacheEntry[]>}
 */
async function listCaches(repository, token, ref) {
  /** @type {CacheEntry[]} */
  const all = [];
  for (let page = 1; ; page += 1) {
    const url = new URL(`https://api.github.com/repos/${repository}/actions/caches`);
    url.searchParams.set("per_page", "100");
    url.searchParams.set("page", String(page));
    url.searchParams.set("ref", ref);

    const res = await fetch(url, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
    if (!res.ok) {
      throw new Error(`Failed to list Actions caches (page ${page}): HTTP ${res.status} ${await res.text()}`);
    }
    /** @type {{ total_count?: number, actions_caches?: CacheEntry[] }} */
    const body = await res.json();
    const batch = body.actions_caches ?? [];
    all.push(...batch);
    if (batch.length < 100 || (typeof body.total_count === "number" && all.length >= body.total_count)) {
      break;
    }
  }
  return all;
}

/**
 * Deletes a single GitHub Actions cache entry by ID: "gone" if something else
 * already did (404), "limited" if GitHub's rate limit refused the request.
 * @param {string} repository
 * @param {string} token
 * @param {number} id
 * @returns {Promise<"deleted" | "gone" | "limited">}
 */
export async function deleteCache(repository, token, id) {
  const res = await fetch(`https://api.github.com/repos/${repository}/actions/caches/${id}`, {
    method: "DELETE",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (res.ok) return "deleted";
  if (res.status === 404) return "gone";
  const body = await res.text();
  // A 403 is also how GitHub refuses a token without `actions: write`, which must still fail.
  if (res.status === 429 || (res.status === 403 && /rate limit/i.test(body))) return "limited";
  throw new Error(`Failed to delete Actions cache ${id}: HTTP ${res.status} ${body}`);
}

async function main() {
  const repository = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  const ref = process.env.CACHE_REF ?? "refs/heads/main";
  const keepRuns = Number(process.env.KEEP_RUNS ?? DEFAULT_KEEP_RUNS);

  if (!repository || !token) {
    throw new Error("GITHUB_REPOSITORY and GITHUB_TOKEN must be set");
  }
  if (!Number.isInteger(keepRuns) || keepRuns < 1) {
    throw new Error(`KEEP_RUNS must be a positive integer, got ${process.env.KEEP_RUNS}`);
  }

  const caches = await listCaches(repository, token, ref);
  const { indexes, blobs, toDelete } = selectCachesToPrune(caches, { keepRuns });

  let deleted = 0;
  let freedBytes = 0;
  for (const entry of toDelete) {
    const result = await deleteCache(repository, token, entry.id);
    // Housekeeping shouldn't fail main: the next run picks up what is left.
    if (result === "limited") {
      console.log("::warning::GitHub's rate limit stopped the prune early; the next run continues it.");
      break;
    }
    if (result === "deleted") {
      deleted += 1;
      freedBytes += entry.size_in_bytes ?? 0;
    }
  }

  const freedMb = (freedBytes / (1024 * 1024)).toFixed(1);
  console.log(
    `Pruned ${deleted}/${toDelete.length} BuildKit caches (${indexes.length} superseded indexes, ${blobs.length} stale blobs, ~${freedMb} MiB freed) on ${ref}.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
