/** A public portal's slug: 2-50 lowercase letters, numbers or hyphens, starting
 *  and ending with a letter or number. The dashboard's PortalSettingsEditor
 *  checks the same. */
export const PORTAL_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]$/;

/** Another project already uses this public portal slug. Every store driver
 *  throws this so the route answers 409 whichever store is behind it. */
export class PortalSlugConflictError extends Error {
  constructor(slug: string, options?: { cause?: unknown }) {
    super(`Portal slug "${slug}" is already taken`, options);
    this.name = "PortalSlugConflictError";
  }
}
