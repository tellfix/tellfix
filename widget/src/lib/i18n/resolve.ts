import type { WidgetCopyOverrides, WidgetLocale } from "@tellfix/shared";
import { EN_MESSAGES } from "./en.ts";
import { LOCALE_CATALOGS } from "./locales.ts";
import type { WidgetMessages } from "./types.ts";

export const SUPPORTED_LOCALES: readonly WidgetLocale[] = ["en", "es", "fr", "de", "pt", "ja", "nl", "it"];

const SUPPORTED_SET: ReadonlySet<string> = new Set(SUPPORTED_LOCALES);

/** Normalize a BCP-47 language tag (e.g. `"es-MX"`, `"pt_BR"`) to a built-in
 *  `WidgetLocale`, or null when unsupported. */
export function normalizeLocale(raw?: string | null): WidgetLocale | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  const primary = trimmed.split(/[-_]/)[0] ?? "";
  return SUPPORTED_SET.has(primary) ? (primary as WidgetLocale) : null;
}

/** Auto-detect the best supported locale from the host document's `<html lang>`
 *  and the browser's language list, falling back to `"en"`. */
export function detectLocale(docLang?: string | null, browserLangs?: readonly string[]): WidgetLocale {
  const fromDoc = normalizeLocale(
    docLang !== undefined ? docLang : typeof document !== "undefined" ? document.documentElement?.lang : undefined,
  );
  if (fromDoc) return fromDoc;

  const list =
    browserLangs !== undefined
      ? browserLangs
      : typeof navigator !== "undefined"
        ? navigator.languages?.length
          ? navigator.languages
          : navigator.language
            ? [navigator.language]
            : []
        : [];

  for (const candidate of list) {
    const matched = normalizeLocale(candidate);
    if (matched) return matched;
  }
  return "en";
}

/** Resolve a locale setting (`"auto"`, `"es"`, `"fr-CA"`, etc.) to a concrete
 *  built-in `WidgetLocale`, falling back to `"en"`. */
export function resolveLocale(
  setting?: string | null,
  docLang?: string | null,
  browserLangs?: readonly string[],
): WidgetLocale {
  if (!setting) return "en";
  if (setting.trim().toLowerCase() === "auto") {
    return detectLocale(docLang, browserLangs);
  }
  return normalizeLocale(setting) ?? "en";
}

/** Resolve the full message catalog for `locale`, falling back to English for
 *  any missing key, then applying non-empty trimmed copy overrides. */
export function resolveMessages(locale: WidgetLocale, overrides?: WidgetCopyOverrides): WidgetMessages {
  const base: WidgetMessages = {
    ...EN_MESSAGES,
    ...(LOCALE_CATALOGS[locale] ?? EN_MESSAGES),
  };
  if (!overrides) return base;

  const panelTitle = overrides.panelTitle?.trim();
  const screenshotLabel = overrides.screenshotLabel?.trim();
  const submitLabel = overrides.submitLabel?.trim();
  const confirmationMessage = overrides.confirmationMessage?.trim();

  return {
    ...base,
    ...(panelTitle ? { panelTitle, launcherLabel: panelTitle } : {}),
    ...(screenshotLabel ? { screenshotLabel } : {}),
    ...(submitLabel ? { submitLabel } : {}),
    ...(confirmationMessage ? { confirmationMessage } : {}),
  };
}
