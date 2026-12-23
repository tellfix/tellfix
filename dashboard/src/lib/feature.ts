import type { Feature, FeatureStatus, IssueListItem } from "@tellfix/shared";

import { newestFirst } from "./issue";

/** Every status, in the order a feature moves through them. */
export const FEATURE_STATUSES: ReadonlyArray<{ value: FeatureStatus; label: string }> = [
  { value: "under_review", label: "Under review" },
  { value: "planned", label: "Planned" },
  { value: "in_progress", label: "In progress" },
  { value: "shipped", label: "Shipped" },
  { value: "declined", label: "Declined" },
];

export function statusLabel(status: FeatureStatus): string {
  return FEATURE_STATUSES.find((s) => s.value === status)?.label ?? status;
}

/** Still to be built or decided: everything but shipped and declined. */
export function isOpen(feature: Pick<Feature, "status">): boolean {
  return feature.status !== "shipped" && feature.status !== "declined";
}

/** The Features page pills: open ones by default, then each status. */
export const FEATURE_FILTERS = [
  { key: "open", label: "Open", match: isOpen },
  { key: "all", label: "All", match: () => true },
  ...FEATURE_STATUSES.map((s) => ({
    key: s.value,
    label: s.label,
    match: (f: Pick<Feature, "status">) => f.status === s.value,
  })),
] as const;

export type FeatureFilterKey = (typeof FEATURE_FILTERS)[number]["key"];

const VALID_FEATURE_FILTERS = new Set<string>(FEATURE_FILTERS.map((f) => f.key));

/** Parses the Features status filter from URL search params, defaulting to `"open"`. */
export function parseFeatureFilter(params: URLSearchParams): FeatureFilterKey {
  const raw = params.get("status");
  return raw && VALID_FEATURE_FILTERS.has(raw) ? (raw as FeatureFilterKey) : "open";
}

/** Updates the `status` query parameter in `prev`, omitting `"open"` so the default URL stays clean. */
export function updateFeatureFilter(prev: URLSearchParams, nextFilter: FeatureFilterKey): URLSearchParams {
  const next = new URLSearchParams(prev);
  if (nextFilter !== "open") next.set("status", nextFilter);
  else next.delete("status");
  return next;
}

/** Reads the Features board return URL from router state, falling back if missing or outside this project's board. */
export function readFeaturesBack(state: unknown, projectId: string): string {
  const fallback = `/projects/${projectId}/features`;
  if (typeof state !== "object" || state === null || !("back" in state)) return fallback;
  const back = (state as { back: unknown }).back;
  if (typeof back !== "string") return fallback;
  return back === fallback || back.startsWith(`${fallback}?`) ? back : fallback;
}

/** Default roadmap columns in workflow order (declined is opt-in). */
export const ROADMAP_STATUSES: ReadonlyArray<{ value: FeatureStatus; label: string }> = [
  { value: "under_review", label: "Under review" },
  { value: "planned", label: "Planned" },
  { value: "in_progress", label: "In progress" },
  { value: "shipped", label: "Shipped" },
];

/** Combined demand: widget requests plus public portal upvotes. */
export function totalDemand(feature: Pick<Feature, "requestCount"> & { voteCount?: number }): number {
  return feature.requestCount + (feature.voteCount ?? 0);
}

/** Most asked for first; between equals, the one touched last. */
export function byDemand<T extends Pick<Feature, "requestCount" | "updatedAt"> & { voteCount?: number }>(
  features: T[],
): T[] {
  return [...features].sort((a, b) => totalDemand(b) - totalDemand(a) || b.updatedAt.localeCompare(a.updatedAt));
}

/** Feature requests no feature has taken in yet, newest first. */
export function waitingRequests<T extends IssueListItem>(issues: T[]): T[] {
  return newestFirst(issues.filter((i) => i.kind === "feature" && !i.featureId));
}

const TITLE_MAX = 80;

/** A first title for a feature started from a request: the first thing the
 *  end-user said, typed or transcribed. The customer edits it from there. */
export function titleFromRequest(
  issue: Pick<IssueListItem, "text" | "audio" | "video"> & { transcriptTitle?: string },
): string {
  const audioTranscript = typeof issue.audio === "object" ? issue.audio?.transcript : undefined;
  const videoTranscript = issue.video && "transcript" in issue.video ? issue.video.transcript : undefined;
  const said = [issue.text, audioTranscript, videoTranscript, issue.transcriptTitle]
    .flatMap((s) => (s ?? "").split("\n"))
    .map((line) => line.trim().replace(/\s+/g, " "))
    .find((line) => line.length > 0);
  if (!said) return "Untitled feature";
  // by whole characters, so the cut can't leave half an emoji
  const chars = Array.from(said);
  return chars.length <= TITLE_MAX
    ? said
    : `${chars
        .slice(0, TITLE_MAX - 1)
        .join("")
        .trimEnd()}…`;
}

/** A text field's draft after the saved value moves from `before` to `after`
 *  (a reload after any change on the page): it follows the saved value only
 *  while it hasn't been edited. A status change must not wipe a half-written
 *  description. */
export function syncDraft(draft: string, before: string, after: string): string {
  return draft === before ? after : draft;
}
