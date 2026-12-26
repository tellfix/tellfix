/** Built-in widget UI locales bundled with the lazy-loaded widget UI. */
export type WidgetLocale = "en" | "es" | "fr" | "de" | "pt" | "ja" | "nl" | "it";

/** Project or embed locale setting: `"auto"` detects from document/browser language. */
export type WidgetLocaleSetting = "auto" | WidgetLocale;

/** Structured plain-text copy override keys editable in dashboard Settings. */
export type WidgetCopyKey = "panelTitle" | "screenshotLabel" | "submitLabel" | "confirmationMessage";

/** Optional plain-text copy overrides for key visitor-facing widget labels. */
export type WidgetCopyOverrides = Partial<Record<WidgetCopyKey, string>>;
