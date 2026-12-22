/** An OAuth app whose provider hasn't approved it for other customers yet. */
export interface ReviewableSettings {
  /** While the provider reviews the app, only this Tellfix team can install it. */
  reviewTeamId?: string;
}

/** Whether a team can start or finish connecting: the app is set up, and
 *  either public or in review with this as its test team. */
export function canInstall(settings: ReviewableSettings | null, teamId: string): boolean {
  return settings !== null && (settings.reviewTeamId === undefined || settings.reviewTeamId === teamId);
}
