import type { Importance, IssueKind } from "@tellfix/shared";

/** In-progress form text and feature metadata, kept for this tab session so a
 *  reload or transient error doesn't drop what the user typed. Binary captures
 *  (screenshots, recordings, voice notes) stay in memory only. */
export const DRAFT_STORAGE_KEY = "tellfix:draft";

export interface StoredDraft {
  kind: IssueKind;
  text: string;
  importance?: Importance;
}

const isIssueKind = (value: unknown): value is IssueKind => value === "bug" || value === "feature";

const isImportance = (value: unknown): value is Importance =>
  value === "nice" || value === "important" || value === "critical";

/** Load a saved draft from `sessionStorage`, optionally filtered by `kind`.
 *  Returns null if nothing is saved, data is malformed, or storage cannot be
 *  reached (e.g. sandboxed frames or private mode). */
export function loadStoredDraft(kind?: IssueKind): StoredDraft | null {
  try {
    const raw = window.sessionStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const candidate = parsed as Record<string, unknown>;
    if (!isIssueKind(candidate.kind) || typeof candidate.text !== "string") return null;
    if (candidate.importance !== undefined && !isImportance(candidate.importance)) return null;
    if (kind && candidate.kind !== kind) return null;
    return {
      kind: candidate.kind,
      text: candidate.text,
      ...(candidate.importance !== undefined && { importance: candidate.importance }),
    };
  } catch {
    return null;
  }
}

/** Save the current draft to `sessionStorage`, or clear it when empty. A
 *  storage that refuses only means the draft stays in memory. */
export function saveStoredDraft(draft: StoredDraft): void {
  try {
    if (draft.text.trim() === "" && draft.importance === undefined) {
      window.sessionStorage.removeItem(DRAFT_STORAGE_KEY);
      return;
    }
    window.sessionStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // private mode, full quota or a sandboxed frame: keep it in memory only
  }
}

/** Remove any saved draft from `sessionStorage`. */
export function clearStoredDraft(): void {
  try {
    window.sessionStorage.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    // private mode or a sandboxed frame
  }
}
