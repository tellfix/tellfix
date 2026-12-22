import type { TeamRole } from "@tellfix/shared";

import { randomBase64Url } from "../auth/tokens.ts";
import type { RateRule } from "./rate-limit.ts";

/** How long an invite can be accepted for. */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Open invites one Team may have at once, so the invite route cannot be used
 *  to mail any number of addresses. */
export const MAX_OPEN_INVITES = 100;

/** How many invite emails a Team may send, and one address may receive from
 *  all Teams together. A resend counts too. */
export const INVITES_PER_TEAM: RateRule = { max: 150, windowMs: 60 * 60 * 1000 };
export const INVITES_PER_ADDRESS: RateRule = { max: 10, windowMs: 24 * 60 * 60 * 1000 };

/** How many links that still work a Team may have at once. */
export const MAX_ACTIVE_INVITE_LINKS = 20;

/** Maximum addresses accepted in a single batch invite request. */
export const MAX_BATCH_INVITES = 25;

/** Prefix for shareable team invite link tokens so leaked ones are recognisable. */
const TEAM_INVITE_TOKEN_PREFIX = "tfi_";

const RANK: Record<TeamRole, number> = { member: 0, admin: 1, owner: 2 };

/** True when `role` can do what `min` can. */
export function atLeast(role: TeamRole, min: TeamRole): boolean {
  return RANK[role] >= RANK[min];
}

// Checked again by the store, with both roles as they are at the change.
export { mayManage } from "../store/team-rules.ts";

/** The name of the Team a first project creates. */
export function defaultTeamName(name: string | null | undefined, email: string | null | undefined): string {
  const who = name?.trim() || email?.trim();
  return who ? `${who}'s team` : "My team";
}

/** The dashboard page that accepts an email invite. */
export function inviteUrl(dashboardOrigin: string, inviteId: string): string {
  return `${dashboardOrigin}/invite/${inviteId}`;
}

/** A new shareable team invite link token: prefix + 256 random bits. */
export function newTeamInviteToken(): string {
  return `${TEAM_INVITE_TOKEN_PREFIX}${randomBase64Url(32)}`;
}

/** The dashboard page that accepts a shareable team invite link. */
export function joinUrl(dashboardOrigin: string, token: string): string {
  return `${dashboardOrigin}/join/${token}`;
}

/** Addresses compare the way Auth.js stores them. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
