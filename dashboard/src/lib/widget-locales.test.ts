import { describe, expect, it } from "vitest";

import { LOCALE_CATALOGS } from "../../../widget/src/lib/i18n/locales.ts";
import { WIDGET_PREVIEW_STRINGS } from "./widget-locales";

// The preview keeps its own few strings, so Settings doesn't load every
// catalog: they must be the ones visitors see.
describe("WIDGET_PREVIEW_STRINGS", () => {
  it("says what the widget says, in every language", () => {
    expect(Object.keys(WIDGET_PREVIEW_STRINGS)).toEqual(Object.keys(LOCALE_CATALOGS));
    for (const [locale, preview] of Object.entries(WIDGET_PREVIEW_STRINGS)) {
      expect(LOCALE_CATALOGS[locale as keyof typeof LOCALE_CATALOGS]).toMatchObject(preview);
    }
  });
});
