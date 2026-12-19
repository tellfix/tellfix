import { randomBase64Url } from "../auth/tokens.ts";
import type { IssueShareRecord } from "../store/types.ts";

// Guest share links (packages/shared/src/shares.ts): token generation,
// validity checks, and URL formatting. Stores keep only the SHA-256 hash.

/** Every guest share token starts with this, so a leaked one is recognisable. */
export const SHARE_TOKEN_PREFIX = "tfs_";

/** A new guest share token: the prefix and 256 random bits. */
export function newShareToken(): string {
  return `${SHARE_TOKEN_PREFIX}${randomBase64Url(32)}`;
}

/** Whether the share link works at `now`: not revoked, not expired. */
export function shareWorks(share: Pick<IssueShareRecord, "revokedAt" | "expiresAt">, now: Date): boolean {
  return share.revokedAt === null && (share.expiresAt === null || now < share.expiresAt);
}

/** The guest-facing dashboard URL for a share token. */
export function shareUrl(dashboardOrigin: string, token: string): string {
  return `${dashboardOrigin.replace(/\/$/, "")}/share/${token}`;
}

/** The files a guest may load from a shared report, one URL each. */
export const SHARED_FILE_KINDS = ["screenshot", "crop", "video", "audio", "session", "events", "crash"] as const;
export type SharedFileKind = (typeof SHARED_FILE_KINDS)[number];

export function isSharedFileKind(value: string): value is SharedFileKind {
  return (SHARED_FILE_KINDS as readonly string[]).includes(value);
}

/** Where a guest loads one of a shared report's files: behind the share's own
 *  token, so it stops working the moment the share does (unlike `/f/` links,
 *  which never expire). */
export function sharedFileUrl(publicUrl: string, token: string, kind: SharedFileKind): string {
  return `${publicUrl.replace(/\/$/, "")}/api/shared/${encodeURIComponent(token)}/files/${kind}`;
}
