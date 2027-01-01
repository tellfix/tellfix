import type { WidgetCopyOverrides, WidgetLocale } from "@tellfix/shared";
import { EN_MESSAGES } from "./en.ts";
import { LOCALE_CATALOGS } from "./locales.ts";
import type { WidgetMessages } from "./types.ts";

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
