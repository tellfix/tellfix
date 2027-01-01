import { issueSearchText, noStatusCounts, searchWords } from "../../src/lib/issue-search.ts";
import type { Doc, Id } from "../_generated/dataModel";
import type { DatabaseReader, DatabaseWriter } from "../_generated/server";
import type { IssueDoc } from "../validators.ts";

type IssueIndex = NonNullable<Doc<"projects">["issueIndex"]>;

export function emptyIssueIndex(): IssueIndex {
  return { bug: noStatusCounts(), feature: noStatusCounts(), oldest: null, cursor: null };
}

export function changeCount(index: IssueIndex, row: IssueDoc, delta: number) {
  index[row.kind ?? "bug"][row.status ?? "open"] += delta;
}

// Convex tokenizes on punctuation and matches word prefixes. Encode three
// consecutive UTF-16 units as one ASCII word so *any* substring (including
// punctuation, non-Latin text and parts of words) can supply a necessary
// condition. The full shared predicate still decides every match.
function trigram(text: string, i: number) {
  return (text.charCodeAt(i) * 2 ** 32 + text.charCodeAt(i + 1) * 65536 + text.charCodeAt(i + 2))
    .toString(36)
    .padStart(10, "0");
}

export function searchTermsForIssue(row: IssueDoc) {
  const text = issueSearchText(row);
  const terms = new Set<string>();
  for (let i = 0; i + 2 < text.length; i++) {
    terms.add(trigram(text, i));
    // Keep entries under 23 KiB. Always include overflow reports among
    // candidates, even when a term occurs only at the end of a transcript.
    if (terms.size > 2048) return "overflow";
  }
  return [...terms].join(" ");
}

export function searchEntry(db: DatabaseReader, issue: Id<"issues">) {
  return db
    .query("issueSearch")
    .withIndex("by_issue", (q) => q.eq("issue", issue))
    .unique();
}

export async function indexIssue(db: DatabaseWriter, index: IssueIndex, issue: Id<"issues">, row: IssueDoc) {
  changeCount(index, row, 1);
  // A lower bound, safe even after deletion. Older indexes with no bound
  // stay unknown until rebuilt, since they can contain earlier imports.
  if (index.oldest !== undefined) index.oldest = Math.min(index.oldest ?? row.createdAt, row.createdAt);
  const { projectId, createdAt, id } = row;
  await db.insert("issueSearch", { issue, projectId, createdAt, id, terms: searchTermsForIssue(row) });
}

export async function deleteSearchEntry(db: DatabaseWriter, issue: Id<"issues">) {
  const entry = await searchEntry(db, issue);
  if (entry) await db.delete("issueSearch", entry._id);
  return !!entry;
}

/** Only use relevance-ranked results when we have the entire candidate set.
 * A broad search falls back to the ordered index, never a truncated top N. */
export async function searchCandidates(db: DatabaseReader, projectId: string, query: string) {
  const word = searchWords(query).reduce((best, w) => (w.length > best.length ? w : best), "");
  if (word.length < 3) return null;
  const candidates = [];
  for (const term of [trigram(word, Math.floor((word.length - 3) / 2)), "overflow"]) {
    const rows = await db
      .query("issueSearch")
      .withSearchIndex("by_terms", (q) => q.search("terms", term).eq("projectId", projectId))
      .take(129 - candidates.length);
    candidates.push(...rows);
    if (candidates.length > 128) return null;
  }
  return candidates.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}
