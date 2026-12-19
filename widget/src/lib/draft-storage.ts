import type { Importance, IssueKind } from "@tellfix/shared";

/** What the user typed into a bug or feature form, and a feature's
 *  importance, kept for this tab so a reload doesn't drop it. Only the words:
 *  screenshots, recordings, voice notes and the email address stay in
 *  memory. `sessionStorage` is the host page's, so each draft is named by a
 *  scope (the project key) and the page it was typed on, and comes back only
 *  there. */
export const DRAFT_STORAGE_PREFIX = "tellfix:draft:";

export const draftStorageKey = (scope: string) => `${DRAFT_STORAGE_PREFIX}${scope}`;

export interface StoredDraft {
  kind: IssueKind;
  text: string;
  importance?: Importance;
}

const isIssueKind = (value: unknown): value is IssueKind => value === "bug" || value === "feature";

const isImportance = (value: unknown): value is Importance =>
  value === "nice" || value === "important" || value === "critical";

const currentPage = () => window.location.pathname;

/** The draft saved for `scope` on this page, if it is a `kind` one. Null if
 *  nothing is saved, it was typed on another page, it is malformed, or
 *  storage can't be reached (a sandboxed frame, some private modes). */
export function loadStoredDraft(scope: string, kind: IssueKind): StoredDraft | null {
  try {
    const raw = window.sessionStorage.getItem(draftStorageKey(scope));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const candidate = parsed as Record<string, unknown>;
    if (!isIssueKind(candidate.kind) || typeof candidate.text !== "string") return null;
    if (candidate.importance !== undefined && !isImportance(candidate.importance)) return null;
    if (candidate.kind !== kind || candidate.page !== currentPage()) return null;
    return {
      kind: candidate.kind,
      text: candidate.text,
      ...(candidate.importance !== undefined && { importance: candidate.importance }),
    };
  } catch {
    return null;
  }
}

/** Save the draft for `scope` on this page, or forget it once empty. A
 *  storage that refuses only means the draft stays in memory. */
export function saveStoredDraft(scope: string, draft: StoredDraft): void {
  try {
    if (draft.text.trim() === "" && draft.importance === undefined) {
      window.sessionStorage.removeItem(draftStorageKey(scope));
      return;
    }
    window.sessionStorage.setItem(draftStorageKey(scope), JSON.stringify({ ...draft, page: currentPage() }));
  } catch {
    // private mode, full quota or a sandboxed frame: kept in memory only
  }
}

/** Forget the draft saved for `scope`: once it is sent, or thrown out. A
 *  screen of your own given `draftScope` calls this when its report is sent. */
export function clearStoredDraft(scope: string | undefined): void {
  if (scope === undefined) return;
  try {
    window.sessionStorage.removeItem(draftStorageKey(scope));
  } catch {
    // private mode or a sandboxed frame
  }
}
