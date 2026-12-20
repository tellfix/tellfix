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
  createdAt: string;
  updatedAt: string;
}
