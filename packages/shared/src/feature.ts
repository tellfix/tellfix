import type { Importance } from "./feedback.ts";
import type { Identity, ReportField } from "./metadata.ts";

/**
 * Where a feature stands, as the customer tells their users. A public board
 * will show it; today the dashboard does.
 *
 * - `under_review` new, not decided yet (where every feature starts)
 * - `planned`      decided, not started
 * - `in_progress`  being built
 * - `shipped`      live
 * - `declined`     not going to happen
 */
export type FeatureStatus = "under_review" | "planned" | "in_progress" | "shipped" | "declined";

/**
 * One thing the customer's users want built, as the customer tracks it. It
 * collects requests: the feature-request Issues end-users file through the
 * widget. The feature's own title, description and status are the customer's
 * words and safe to show publicly; its requests carry who asked and their
 * app's details, and are not.
 */
export interface Feature {
  id: string;
  projectId: string;
  title: string;
  description?: string;
  status: FeatureStatus;
  /** Whether this feature is published on the project's public voting portal. */
  isPublic: boolean;
  /** How many widget requests are attached. */
  requestCount: number;
  /** How many public portal upvotes this feature has. */
  voteCount: number;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
}

/** Minimal reporter metadata projected for feature request rows. */
export interface FeatureRequestMetadata {
  identity?: Identity;
  fields?: ReportField[];
}

/** Lean projection of a feature-request issue attached to a Feature,
 *  returned by `GET /api/features/:id`. Omits embeddings, region,
 *  diagnostic logs, and media attachment URLs. */
export interface FeatureRequest {
  id: string;
  createdAt: string; // ISO 8601
  importance?: Importance;
  text?: string;
  audioTranscript?: string;
  videoTranscript?: string;
  hasAudio: boolean;
  metadata: FeatureRequestMetadata;
}

/** A feature with its requests, newest first. */
export interface FeatureDetail extends Feature {
  requests: FeatureRequest[];
  /** Opaque cursor for the next page of older requests, present when more follow. */
  nextCursor?: string;
}

/**
 * Customer-authored feature fields safe to show on the unauthenticated public
 * voting portal and roadmap. Never carries `projectId`, attached widget
 * requests, reporter identities, emails, screenshots, or app metadata.
 */
export interface PublicFeature {
  id: string;
  title: string;
  description?: string;
  status: FeatureStatus;
  /** Attached widget request count. */
  requestCount: number;
  /** Public portal upvote count. */
  voteCount: number;
  /** Combined demand (`requestCount + voteCount`). */
  demandCount: number;
  /** Whether the requesting visitor currently has an active vote on this item. */
  voted: boolean;
  /** Number of public comments on this feature. */
  commentCount: number;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
}

/** Public portal payload returned by `GET /api/portal/:slug/features`. */
export interface PublicPortal {
  projectName: string;
  slug: string;
  showDeclined: boolean;
  /** Whether visitors may submit new ideas into the private triage queue. */
  allowSubmissions: boolean;
  /** Whether visitors may read and post public comments on portal features. */
  allowComments: boolean;
  /** Whether a voter who leaves an email will get one when the feature ships. */
  notifies: boolean;
  /** The Team's plan has white-label branding: the page names the project, not Tellfix. */
  whiteLabel: boolean;
  features: PublicFeature[];
}

/** Response returned by `POST /api/portal/:slug/features/:id/vote`. */
export interface PublicVoteResult {
  featureId: string;
  voted: boolean;
  voteCount: number;
  requestCount: number;
  demandCount: number;
}

/** A public comment on a roadmap feature. Never exposes guest emails, team
 *  emails, user ids, or internal issue ids. */
export interface PublicFeatureComment {
  id: string;
  parentCommentId?: string;
  body: string;
  authorName: string;
  authorKind: "team" | "guest";
  createdAt: string;
  updatedAt: string;
}

/** Response returned by `POST /api/portal/:slug/submissions`. Never leaks
 *  internal issue ids. */
export interface PublicSubmissionResult {
  submitted: true;
}
