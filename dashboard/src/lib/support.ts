/**
 * Help and support page linked from dashboard navigation, billing activation
 * timeouts, and error fallbacks. Tellfix's hosted service sets
 * VITE_SUPPORT_URL (.env.production); a self-hosted copy sets its own or
 * VITE_SUPPORT_URL= (empty) to hide Tellfix's support links.
 */
import { trimTrailingSlashes } from "./utils";

export function supportUrl(raw: string | undefined): string | null {
  const url = trimTrailingSlashes(raw?.trim() ?? "");
  return url || null;
}

export const SUPPORT_URL = supportUrl(import.meta.env.VITE_SUPPORT_URL as string | undefined);
