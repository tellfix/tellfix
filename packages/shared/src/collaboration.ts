import type { IntegrationProvider } from "./integrations.ts";
import type { IssuePriority } from "./issue.ts";

/** A normalized, project-scoped tag governed by team admins. */
export interface ProjectTag {
  id: string;
  projectId: string;
  name: string;
  slug: string;
  description?: string;
  createdAt: string;
}

/** Teammate assigned to a report. */
export interface IssueAssignee {
  id: string;
  name?: string;
  email: string;
  image?: string;
}

/** Author or resolver of an issue comment. */
export interface CommentUser {
  id: string;
  name?: string;
  email?: string;
  image?: string;
}

/** Whether a comment stays internal to the team or is visible to reporters and guests. */
export type CommentVisibility = "internal" | "public";

/** Delivery state of an outbound public comment push to a linked tracker. */
export type CommentSyncStatus = "pending" | "synced" | "failed";

/** Machine-readable reason an outbound comment sync failed. */
export type CommentSyncErrorCode = "needs_reauth";

/** Per-destination outbound sync state for a public Tellfix comment. */
export interface CommentSyncState {
  destinationId: string;
  provider: IntegrationProvider;
  status: CommentSyncStatus;
  error?: string;
  errorCode?: CommentSyncErrorCode;
  attempts: number;
  updatedAt: string;
}

/** GET /api/issues/:id/comments/audience: who a new public comment would reach
 *  right now, for the composer to say before it is sent. A reply in a guest's
 *  thread emails nobody, whatever `reporterEmail` says. */
export interface PublicReplyAudience {
  /** The reporter's address it is emailed to; null when they left no valid
   *  email or unsubscribed. */
  reporterEmail: string | null;
  /** Whether a working share link shows the report's public comments. */
  onShareLink: boolean;
}

/** One discussion comment on a report. Nesting is limited to one
 *  level: replies carry `parentCommentId` pointing to a root comment. */
export interface IssueComment {
  id: string;
  issueId: string;
  authorId?: string;
  author?: CommentUser;
  guestName?: string;
  guestEmail?: string;
  parentCommentId?: string;
  visibility: CommentVisibility;
  body: string;
  mentionedUserIds: string[];
  resolvedAt?: string;
  resolvedBy?: string;
  resolvedByUser?: CommentUser;
  externalProvider?: IntegrationProvider;
  externalDestinationId?: string;
  externalCommentId?: string;
  externalAuthorName?: string;
  outboundSyncs?: CommentSyncState[];
  createdAt: string;
  updatedAt: string;
}

/** Whether a saved view is private to its creator or shared with the team. */
export type SavedViewVisibility = "personal" | "team";

/** Triage tab stored in a saved view. */
export type SavedViewTab = "inbox" | "open" | "done" | "all";

/** Content filter stored in a saved view. */
export type SavedViewContentFilter = "all" | "replay" | "video" | "errors" | "crash" | "failed_delivery";

/** Sort order stored in a saved view. */
export type SavedViewSort = "newest" | "priority";

/** Serializable filter payload matching ReportsQueryState (all nine fields). */
export interface SavedViewFilters {
  tab?: SavedViewTab | null;
  filter?: SavedViewContentFilter;
  priorities?: IssuePriority[];
  sort?: SavedViewSort;
  q?: string;
  hide?: string[];
  assignee?: string;
  tag?: string;
  unresolved?: boolean;
}

/** A named report filter preset persisted in the database. */
export interface SavedView {
  id: string;
  /** Null when scoped to All projects. */
  projectId: string | null;
  /** Owning team id (set for project-scoped views and team all-projects views). */
  teamId: string | null;
  createdBy: string;
  name: string;
  visibility: SavedViewVisibility;
  pinned: boolean;
  filters: SavedViewFilters;
  /** Whether the requesting user may update, rename, pin/unpin, or delete this view. */
  canEdit: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Request body for POST /api/projects/:id/views. */
export interface CreateSavedViewInput {
  name: string;
  visibility?: SavedViewVisibility;
  pinned?: boolean;
  /** Only used when creating a Team view in the All-projects scope. */
  teamId?: string;
  filters: SavedViewFilters;
}

/** Request body for PATCH /api/projects/:id/views/:viewId. */
export interface UpdateSavedViewInput {
  name?: string;
  visibility?: SavedViewVisibility;
  pinned?: boolean;
  filters?: SavedViewFilters;
}
