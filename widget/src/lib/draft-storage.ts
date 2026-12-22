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
  formValues?: Record<string, string | boolean>;
}

const isIssueKind = (value: unknown): value is IssueKind => value === "bug" || value === "feature";

const isImportance = (value: unknown): value is Importance =>
  value === "nice" || value === "important" || value === "critical";

function parseFormValues(raw: unknown): Record<string, string | boolean> | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string | boolean> = {};
  let hasEntries = false;
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string" || typeof v === "boolean") {
      out[k] = v;
      hasEntries = true;
    }
  }
  return hasEntries ? out : undefined;
}

function hasNonEmptyFormValues(values: Record<string, string | boolean> | undefined): boolean {
  if (!values) return false;
  return Object.values(values).some((v) => (typeof v === "boolean" ? v : v.trim().length > 0));
}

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
    const formValues = parseFormValues(candidate.formValues);
    return {
      kind: candidate.kind,
      text: candidate.text,
      ...(candidate.importance !== undefined && { importance: candidate.importance }),
      ...(formValues !== undefined && { formValues }),
    };
  } catch {
    return null;
  }
}

/** Save the draft for `scope` on this page, or forget it once empty. A
 *  storage that refuses only means the draft stays in memory. */
export function saveStoredDraft(scope: string, draft: StoredDraft): void {
  try {
    if (draft.text.trim() === "" && draft.importance === undefined && !hasNonEmptyFormValues(draft.formValues)) {
      window.sessionStorage.removeItem(draftStorageKey(scope));
      return;
    }
    const payload = {
      kind: draft.kind,
      text: draft.text,
      ...(draft.importance !== undefined && { importance: draft.importance }),
      ...(hasNonEmptyFormValues(draft.formValues) && { formValues: draft.formValues }),
      page: currentPage(),
    };
    window.sessionStorage.setItem(draftStorageKey(scope), JSON.stringify(payload));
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
