import type { Issue } from "./issue.ts";

// Guest share links: per-report revocable links that let someone without a
// Tellfix account view a single report in read-only mode. Only the token's
// SHA-256 hash is persisted; the raw token is returned once on creation.

/** A report's active guest share link as a team member sees it. Never carries
 *  the token hash. */
export interface IssueShare {
  id: string;
  issueId: string;
  /** Whether reporter identity, custom fields, review link metadata, and
   *  captured request headers and bodies are included in the guest report
   *  payload. False by default. */
  includeReporter: boolean;
  /** Whether unauthenticated guests with this link can read public comments
   *  and post new public comments. False by default. */
  allowGuestComments: boolean;
  createdAt: string;
  /** Absent on a link that never expires. */
  expiresAt?: string;
  /** Present once revoked: the link no longer works. */
  revokedAt?: string;
}

/** POST /api/issues/:id/share: the newly created share link, with its secret
 *  token and full URL returned this once. */
export interface CreatedIssueShare extends IssueShare {
  token: string;
  url: string;
}

/** GET /api/issues/:id/share. */
export interface IssueShareState {
  share: IssueShare | null;
}

/** PATCH /api/issues/:id/share. */
export interface IssueSharePatch {
  includeReporter?: boolean;
  allowGuestComments?: boolean;
  /** Days from now until the link expires, or null for never. */
  expiresInDays?: number | null;
}

/** A public comment returned on GET/POST /api/shared/:token/comments.
 *  Never exposes internal notes, team emails, user ids, guest emails, or
 *  @mention metadata. */
export interface SharedComment {
  id: string;
  parentCommentId?: string;
  body: string;
  authorName: string;
  authorKind: "team" | "guest";
  createdAt: string;
  updatedAt: string;
}

/** GET /api/shared/:token: guest report payload. Leaves out what
 *  only the Team sees: its project id, deliveries, merges, feature, assignee,
 *  tags, internal discussion, and which emails went to the reporter. Unless
 *  `includeReporter` is true, it also leaves out the reporter's identity
 *  (with any email the widget captured), custom fields and review link, and
 *  the headers and bodies of captured requests. File URLs go through the
 *  share's own token, and each file's `key` is its kind, not a storage key. */
export type SharedIssue = Omit<
  Issue,
  | "projectId"
  | "deliveries"
  | "duplicateOf"
  | "duplicateTarget"
  | "mergedCount"
  | "featureId"
  | "similarCount"
  | "assigneeId"
  | "assignee"
  | "tags"
  | "unresolvedThreadCount"
  | "emails"
> & {
  projectName: string;
  allowGuestComments: boolean;
  /** The Team's plan has white-label branding: the page names the project, not Tellfix. */
  whiteLabel: boolean;
};
