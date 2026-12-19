/**
 * The terms and privacy policy the sign-in page points to. Tellfix's hosted
 * service sets VITE_LEGAL_URL to its legal pages (.env.production); a
 * self-hosted copy has none unless its operator sets their own, and then the
 * sign-in page says nothing about terms rather than quoting Tellfix's.
 */
import { trimTrailingSlashes } from "./utils";

interface LegalLinks {
  terms: string;
  privacy: string;
}

export function legalLinks(base: string | undefined): LegalLinks | null {
  const root = trimTrailingSlashes(base?.trim() ?? "");
  if (!root) return null;
  return { terms: `${root}/terms`, privacy: `${root}/privacy` };
}

export const LEGAL = legalLinks(import.meta.env.VITE_LEGAL_URL as string | undefined);
