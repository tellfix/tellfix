import { describe, expect, it } from "vitest";
import { EN_MESSAGES } from "./en.ts";
import { LOCALE_CATALOGS } from "./locales.ts";
import { detectLocale, normalizeLocale, resolveLocale, SUPPORTED_LOCALES } from "./locale.ts";
import { resolveMessages } from "./resolve.ts";

describe("widget i18n resolution", () => {
  it("normalizes region tags and underscores to supported base locales", () => {
    expect(normalizeLocale("es-MX")).toBe("es");
    expect(normalizeLocale("pt_BR")).toBe("pt");
    expect(normalizeLocale("JA")).toBe("ja");
    expect(normalizeLocale("fr-CA")).toBe("fr");
    expect(normalizeLocale("xx-YY")).toBeNull();
    expect(normalizeLocale("")).toBeNull();
    expect(normalizeLocale(undefined)).toBeNull();
  });

  it("detectLocale checks document.documentElement.lang first, then browser languages, then en", () => {
    expect(detectLocale("de-AT", ["es-ES", "fr-FR"])).toBe("de");
    expect(detectLocale("ko-KR", ["zh-CN", "pt-BR"])).toBe("pt");
    expect(detectLocale("", ["it-IT"])).toBe("it");
    expect(detectLocale("ko", ["zh", "ar"])).toBe("en");
  });

  it("resolveLocale resolves explicit locales, auto mode, and falls back to en", () => {
    expect(resolveLocale("ja-JP", "nl-NL", ["fr-FR"])).toBe("ja");
    expect(resolveLocale("auto", "nl-NL", ["fr-FR"])).toBe("nl");
    expect(resolveLocale("auto", "", ["fr-FR"])).toBe("fr");
    expect(resolveLocale("fr", "nl-NL", ["es-ES"])).toBe("fr");
    expect(resolveLocale("unknown", "de-DE", ["es-ES"])).toBe("en");
    expect(resolveLocale(undefined, "de-DE", ["es-ES"])).toBe("en");
  });

  it("resolveMessages applies non-blank overrides and falls back to locale catalog then English", () => {
    const msgs = resolveMessages("es", {
      panelTitle: "Reportar error",
      screenshotLabel: "   ",
      submitLabel: "Mandar",
    });
    expect(msgs.panelTitle).toBe("Reportar error");
    expect(msgs.launcherLabel).toBe("Reportar error");
    expect(msgs.screenshotLabel).toBe(LOCALE_CATALOGS.es.screenshotLabel);
    expect(msgs.submitLabel).toBe("Mandar");
    expect(msgs.confirmationMessage).toBe(LOCALE_CATALOGS.es.confirmationMessage);
    expect(msgs.close).toBe(LOCALE_CATALOGS.es.close);
  });

  it("ships complete non-empty message catalogs for all 8 supported locales", () => {
    const keys = Object.keys(EN_MESSAGES) as (keyof typeof EN_MESSAGES)[];
    for (const locale of SUPPORTED_LOCALES) {
      const catalog = LOCALE_CATALOGS[locale];
      expect(catalog).toBeDefined();
      for (const key of keys) {
        const val = catalog[key];
        if (typeof val === "string") {
          expect(val.trim().length, `${locale}.${key}`).toBeGreaterThan(0);
        } else {
          for (const [corner, label] of Object.entries(val)) {
            expect(label.trim().length, `${locale}.corners.${corner}`).toBeGreaterThan(0);
          }
        }
      }
    }
  });
});
