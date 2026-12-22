import type { IssueStatus, SimilarityReason } from "@tellfix/shared";

import type { IssueRecord, SimilarityMetadata, SimilarityRegion } from "../store/types.ts";

// Duplicate detection: which open reports look like the same problem. Plain
// heuristics over what every report carries (the page, the element, the
// console errors and the words), plus, when the project has an AI key of its
// own, how close the embeddings of what they say are. It only suggests:
// merging is always someone's click, and nothing is closed by it.

/** The reports a new one can duplicate: those still being worked on. */
export const OPEN_STATUSES: readonly IssueStatus[] = ["new", "open", "in_progress"];

/** How many of a project's newest open reports are compared, so a long
 *  backlog costs a bounded read. */
export const CANDIDATE_LIMIT = 200;

/** The score at which two reports count as similar. */
const SIMILAR_THRESHOLD = 0.5;

// What each signal adds to the score. No one alone reaches the threshold:
// two reports on the same page, or with the same words on different pages,
// are not yet the same problem.
const WEIGHT = { page: 0.25, element: 0.15, error: 0.3, text: 0.45 } as const;

export type Comparable = Pick<
  IssueRecord,
  "id" | "kind" | "text" | "audioTranscript" | "videoTranscript" | "embedding"
> & {
  region: SimilarityRegion | null;
  metadata: SimilarityMetadata;
};

/** What a report is compared by, worked out once per report. */
interface Fingerprint {
  id: string;
  kind: IssueRecord["kind"];
  page: string | null;
  element: string | null;
  errors: Set<string>;
  words: Set<string>;
  /** The whole text, normalised, for reports too short to have many words. */
  said: string;
  embedding: readonly number[] | null;
  embeddingNormSquared?: number | null;
}

interface Similarity {
  score: number;
  reasons: SimilarityReason[];
}

/** What a report says, typed or spoken. */
function saidOf(row: Pick<IssueRecord, "text" | "audioTranscript" | "videoTranscript">): string {
  return [row.text, row.audioTranscript, row.videoTranscript]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join("\n");
}

// Segments that name one record rather than a page: numbers, UUIDs, hashes.
const ID_SEGMENT =
  /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}|[A-Za-z0-9_-]{20,})$/i;

/** The page a report was sent from, without what varies between visits to
 *  it: the query, the fragment, and ids in the path (`/orders/42` and
 *  `/orders/43` are the same page). Null when the address doesn't parse. */
export function pageOf(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  // Hash routers keep the page after the #.
  const route = parsed.hash.startsWith("#/") ? (parsed.hash.slice(1).split("?")[0] ?? "") : "";
  const path = `${parsed.pathname}/${route}`
    .split("/")
    .filter(Boolean)
    .map((segment) => (ID_SEGMENT.test(segment) ? ":id" : segment.toLowerCase()))
    .join("/");
  return `${parsed.host.toLowerCase()}/${path}`;
}

/** A selector without its positions, so the third row's button and the
 *  fourth's are one element. */
export function elementOf(selector: string | undefined | null): string | null {
  const plain = selector
    ?.trim()
    .replace(/:nth-(child|of-type)\(\d+\)/g, "")
    .replace(/\s+/g, " ");
  return plain || null;
}

/** An error message without what changes from one occurrence to the next:
 *  addresses, line and column numbers, ids, quoted values, numbers. */
export function errorOf(message: string): string {
  return (message.split("\n")[0] ?? "")
    .toLowerCase()
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/g, "<url>")
    .replace(/(["'`]).*?\1/g, "<value>")
    .replace(/\b[0-9a-f]{8,}\b/g, "<id>")
    .replace(/\d+/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

const STOP_WORDS = new Set(
  `a an and are as at be but by can cant did didnt do does doesnt dont for from had has have i if in into is isnt it
  its just me my no not of on or our please so that the their them then there this to too was wasnt we were what when
  where which while why will with wont you your im ive get got also all any some very really still again here`.split(
    /\s+/,
  ),
);

/** The words of a text worth comparing: lower case, no stop words, a
 *  plural's trailing s dropped. */
export function wordsOf(text: string): Set<string> {
  const words = new Set<string>();
  for (const raw of text
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 2 || STOP_WORDS.has(raw)) continue;
    words.add(raw.length > 3 && raw.endsWith("s") && !raw.endsWith("ss") ? raw.slice(0, -1) : raw);
  }
  return words;
}

function squaredNorm(v: readonly number[] | null): number | null {
  if (!v || v.length === 0) return null;
  let sum = 0;
  for (const x of v) sum += (x ?? 0) ** 2;
  return sum === 0 ? null : sum;
}

export function fingerprint(row: Comparable): Fingerprint {
  const words = wordsOf(saidOf(row));
  return {
    id: row.id,
    kind: row.kind,
    page: pageOf(row.metadata.url),
    element: elementOf(row.metadata.selector ?? row.region?.selector),
    errors: new Set(row.metadata.consoleErrors.map(errorOf).filter(Boolean)),
    words,
    said: [...words].join(" "),
    embedding: row.embedding,
    embeddingNormSquared: squaredNorm(row.embedding),
  };
}

function overlap<T>(a: Set<T>, b: Set<T>): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const item of small) if (large.has(item)) shared++;
  return shared;
}

function hasOverlap<T>(a: Set<T>, b: Set<T>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const item of small) if (large.has(item)) return true;
  return false;
}

/** How alike two texts are, 0 to 1: the share of their words they have in
 *  common, where half of them shared already counts as alike. */
function textSimilarity(a: Fingerprint, b: Fingerprint): number {
  if (a.words.size === 0 || b.words.size === 0) return 0;
  if (a.said === b.said) return 1;
  // A word or two in common between two one-word reports says little.
  if (Math.min(a.words.size, b.words.size) < 2) return 0;
  const shared = overlap(a.words, b.words);
  const jaccard = shared / (a.words.size + b.words.size - shared);
  return Math.min(1, jaccard / 0.5);
}

/** Cosine similarity, or null when the two can't be compared. */
export function cosine(a: readonly number[] | null, b: readonly number[] | null): number | null {
  if (!a || !b || a.length === 0 || a.length !== b.length) return null;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return na === 0 || nb === 0 ? null : dot / Math.sqrt(na * nb);
}

/** How close two embeddings' meaning is, 0 to 1. Unrelated sentences sit
 *  around 0.3 to 0.5 on today's embedding models; the same problem in other
 *  words, above 0.75. */
function meaningSimilarity(a: Fingerprint, b: Fingerprint): number | null {
  let cos: number | null;
  if (a.embeddingNormSquared !== undefined && b.embeddingNormSquared !== undefined) {
    const embA = a.embedding;
    const embB = b.embedding;
    if (
      !embA ||
      !embB ||
      a.embeddingNormSquared === null ||
      b.embeddingNormSquared === null ||
      embA.length !== embB.length
    ) {
      return null;
    }
    let dot = 0;
    for (let i = 0; i < embA.length; i++) {
      dot += (embA[i] ?? 0) * (embB[i] ?? 0);
    }
    // Keep the same rounding as cosine at the similarity threshold.
    cos = dot / Math.sqrt(a.embeddingNormSquared * b.embeddingNormSquared);
  } else {
    cos = cosine(a.embedding, b.embedding);
  }
  return cos === null ? null : Math.max(0, Math.min(1, (cos - 0.55) / 0.3));
}

function roundScore(score: number): number {
  return Math.round(Math.min(1, score) * 100) / 100;
}

/** Score-only threshold check mirroring `compare`, without allocating reasons. */
function isSimilar(a: Fingerprint, b: Fingerprint): boolean {
  if (a.kind !== b.kind || a.id === b.id) return false;
  let score = 0;
  if (a.page !== null && a.page === b.page) score += WEIGHT.page;
  if (a.element !== null && a.element === b.element) score += WEIGHT.element;
  if (hasOverlap(a.errors, b.errors)) score += WEIGHT.error;
  if (roundScore(score) >= SIMILAR_THRESHOLD) return true;
  if (roundScore(score + WEIGHT.text) < SIMILAR_THRESHOLD) return false;
  const words = textSimilarity(a, b);
  if (roundScore(score + WEIGHT.text * words) >= SIMILAR_THRESHOLD) return true;
  const meaning = meaningSimilarity(a, b);
  return meaning !== null && roundScore(score + WEIGHT.text * Math.max(words, meaning)) >= SIMILAR_THRESHOLD;
}

/** How alike two reports are, and why. Reports of different kinds never are. */
export function compare(a: Fingerprint, b: Fingerprint): Similarity {
  if (a.kind !== b.kind || a.id === b.id) return { score: 0, reasons: [] };
  const reasons: SimilarityReason[] = [];
  let score = 0;
  if (a.page !== null && a.page === b.page) {
    score += WEIGHT.page;
    reasons.push("same_page");
  }
  if (a.element !== null && a.element === b.element) {
    score += WEIGHT.element;
    reasons.push("same_element");
  }
  if (hasOverlap(a.errors, b.errors)) {
    score += WEIGHT.error;
    reasons.push("same_error");
  }
  const words = textSimilarity(a, b);
  const meaning = meaningSimilarity(a, b);
  // The embeddings read past different wording; the words still count when
  // they agree more than the meaning does.
  const text = Math.max(words, meaning ?? 0);
  score += WEIGHT.text * text;
  if (text >= 0.5) reasons.push(meaning !== null && meaning > words ? "similar_meaning" : "similar_text");
  return { score: roundScore(score), reasons };
}

interface SimilarMatch<R> extends Similarity {
  row: R;
}

/** The candidates that look like `target`, most alike first, at most
 *  `limit`. Candidates already merged into another report are left out. */
export function findSimilar<R extends Comparable & { duplicateOf?: string | null }>(
  target: Comparable,
  candidates: readonly R[],
  limit = 10,
): Array<SimilarMatch<R>> {
  const mark = fingerprint(target);
  const matches: Array<SimilarMatch<R>> = [];
  for (const row of candidates) {
    if (row.id === target.id || row.duplicateOf != null) continue;
    const similarity = compare(mark, fingerprint(row));
    if (similarity.score >= SIMILAR_THRESHOLD) matches.push({ row, ...similarity });
  }
  return matches.sort((a, b) => b.score - a.score).slice(0, limit);
}

function sameValues<T>(a: readonly T[] | null, b: readonly T[] | null): boolean {
  return a === b || (a !== null && b !== null && a.length === b.length && a.every((value, i) => value === b[i]));
}

// The list and the candidate pool are separate reads. A transcript or embedding
// can arrive between them, so only share comparisons for identical inputs.
function sameInputs(a: Comparable, b: Comparable): boolean {
  return (
    a === b ||
    (a.kind === b.kind &&
      a.text === b.text &&
      a.audioTranscript === b.audioTranscript &&
      a.videoTranscript === b.videoTranscript &&
      a.metadata.url === b.metadata.url &&
      (a.metadata.selector ?? a.region?.selector) === (b.metadata.selector ?? b.region?.selector) &&
      sameValues(a.metadata.consoleErrors, b.metadata.consoleErrors) &&
      sameValues(a.embedding, b.embedding))
  );
}

function countInPoolPairs(
  pool: readonly Fingerprint[],
  inPoolRequested: Uint8Array,
  requestedIndices: readonly number[],
  counts: Map<string, number>,
): void {
  const poolCounts = new Int32Array(pool.length);
  let nextReq = 0;
  for (let i = 0; i < pool.length; i++) {
    const a = pool[i];
    if (!a) continue;
    if (inPoolRequested[i] === 1) {
      nextReq++;
      for (let j = i + 1; j < pool.length; j++) {
        const b = pool[j];
        if (!b || !isSimilar(a, b)) continue;
        poolCounts[i] = (poolCounts[i] ?? 0) + 1;
        if (inPoolRequested[j] === 1) poolCounts[j] = (poolCounts[j] ?? 0) + 1;
      }
      continue;
    }
    for (let r = nextReq; r < requestedIndices.length; r++) {
      const j = requestedIndices[r];
      const b = j !== undefined ? pool[j] : undefined;
      if (j !== undefined && b && isSimilar(a, b)) {
        poolCounts[j] = (poolCounts[j] ?? 0) + 1;
      }
    }
  }
  for (const idx of requestedIndices) {
    const n = poolCounts[idx] ?? 0;
    const mark = pool[idx];
    if (n > 0 && mark) counts.set(mark.id, n);
  }
}

/** For each of `rows` that is open, how many of `candidates` look like it.
 *  Rows with none are left out. */
export function similarCounts(
  rows: readonly (Comparable & Pick<IssueRecord, "status">)[],
  candidates: readonly (Comparable & { duplicateOf?: string | null })[],
): Map<string, number> {
  const counts = new Map<string, number>();
  const openRows = rows.filter((row) => OPEN_STATUSES.includes(row.status));
  if (openRows.length === 0) return counts;

  const pool: Fingerprint[] = [];
  const poolById = new Map<string, { index: number; row: Comparable }>();
  for (const row of candidates) {
    if (row.duplicateOf != null) continue;
    poolById.set(row.id, { index: pool.length, row });
    pool.push(fingerprint(row));
  }
  if (pool.length === 0) return counts;

  const inPoolRequested = new Uint8Array(pool.length);
  const extraRows: (Comparable & Pick<IssueRecord, "status">)[] = [];
  for (const row of openRows) {
    const candidate = poolById.get(row.id);
    if (candidate && sameInputs(row, candidate.row)) {
      inPoolRequested[candidate.index] = 1;
    } else {
      extraRows.push(row);
    }
  }

  const requestedIndices: number[] = [];
  for (let i = 0; i < pool.length; i++) {
    if (inPoolRequested[i] === 1) requestedIndices.push(i);
  }
  if (requestedIndices.length > 0) {
    countInPoolPairs(pool, inPoolRequested, requestedIndices, counts);
  }

  for (const row of extraRows) {
    const mark = fingerprint(row);
    let n = 0;
    for (const other of pool) {
      if (isSimilar(mark, other)) n++;
    }
    if (n > 0) counts.set(row.id, n);
  }

  return counts;
}

/** What to embed of a report: what it says, with the page's title for
 *  context. Null when it says nothing, which leaves the heuristics alone. */
export function embeddingInput(row: Pick<IssueRecord, "text" | "audioTranscript" | "videoTranscript" | "metadata">) {
  const said = saidOf(row);
  if (!said) return null;
  return (row.metadata.title ? `${row.metadata.title}\n${said}` : said).slice(0, 8000);
}
