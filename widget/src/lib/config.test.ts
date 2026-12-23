import { describe, expect, it } from "vitest";
import { readConfig, SCRIPT_SELECTOR, triggerAction } from "./config.ts";

function script(attrs: Record<string, string>): HTMLScriptElement {
  const s = document.createElement("script");
  for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
  return s;
}

describe("readConfig", () => {
  it("parses data-* with sensible defaults", () => {
    const cfg = readConfig(script({ "data-project": "pk_abc", "data-endpoint": "http://x/ingest" }));
    expect(cfg).toMatchObject({
      projectKey: "pk_abc",
      endpoint: "http://x/ingest",
      trigger: "floating",
      position: "bottom-right",
      theme: "dark",
    });
  });

  it("marks comments for agents unless data-comments-for-agent is off", () => {
    const base = { "data-project": "pk", "data-endpoint": "https://x" };
    expect(readConfig(script(base))?.commentsForAgent).toBe(true);
    expect(readConfig(script({ ...base, "data-comments-for-agent": "off" }))?.commentsForAgent).toBe(false);
  });

  it("offers feature requests unless data-feature-requests is off", () => {
    const base = { "data-project": "pk_a", "data-endpoint": "e" };
    expect(readConfig(script(base))?.featureRequests).toBe(true);
    expect(readConfig(script({ ...base, "data-feature-requests": "on" }))?.featureRequests).toBe(true);
    expect(readConfig(script({ ...base, "data-feature-requests": "off" }))?.featureRequests).toBe(false);
  });

  it("lets the end user drag the launcher unless data-draggable is off", () => {
    const base = { "data-project": "pk_a", "data-endpoint": "e" };
    expect(readConfig(script(base))?.draggable).toBe(true);
    expect(readConfig(script({ ...base, "data-draggable": "on" }))?.draggable).toBe(true);
    expect(readConfig(script({ ...base, "data-draggable": "off" }))?.draggable).toBe(false);
  });

  it("enables global keyboard shortcuts unless data-shortcuts is off", () => {
    const base = { "data-project": "pk_a", "data-endpoint": "e" };
    expect(readConfig(script(base))?.shortcuts).toBe(true);
    expect(readConfig(script({ ...base, "data-shortcuts": "on" }))?.shortcuts).toBe(true);
    expect(readConfig(script({ ...base, "data-shortcuts": "off" }))?.shortcuts).toBe(false);
  });

  it("keeps user actions unless data-actions is off", () => {
    const base = { "data-project": "pk_1", "data-endpoint": "https://t.test/ingest" };
    expect(readConfig(script(base))?.actions).toBe(true);
    expect(readConfig(script({ ...base, "data-actions": "off" }))?.actions).toBe(false);
  });

  it("keeps requests unless data-network is off, and every console level only with data-console=all", () => {
    const base = { "data-project": "pk_a", "data-endpoint": "e" };
    expect(readConfig(script(base))).toMatchObject({ network: true, console: "warn" });
    expect(readConfig(script({ ...base, "data-network": "off", "data-console": "all" }))).toMatchObject({
      network: false,
      console: "all",
    });
    expect(readConfig(script({ ...base, "data-console": "everything" }))?.console).toBe("warn");
  });

  it("reads window.Sentry unless data-sentry is off", () => {
    const base = { "data-project": "pk_a", "data-endpoint": "e" };
    expect(readConfig(script(base))?.sentry).toBe(true);
    expect(readConfig(script({ ...base, "data-sentry": "off" }))?.sentry).toBe(false);
  });

  it("is opt-in only with data-opt-in=on, and reads the link switch unless data-opt-in-link is off", () => {
    const base = { "data-project": "pk_a", "data-endpoint": "e" };
    expect(readConfig(script(base))).toMatchObject({ optIn: false, optInLink: true });
    expect(readConfig(script({ ...base, "data-opt-in": "on" }))).toMatchObject({ optIn: true, optInLink: true });
    expect(readConfig(script({ ...base, "data-opt-in": "yes" }))?.optIn).toBe(false);
    expect(readConfig(script({ ...base, "data-opt-in": "on", "data-opt-in-link": "off" }))).toMatchObject({
      optIn: true,
      optInLink: false,
    });
  });

  it("reads data-theme, keeping dark for an unknown one", () => {
    const base = { "data-project": "pk_a", "data-endpoint": "e" };
    expect(readConfig(script({ ...base, "data-theme": "light" }))?.theme).toBe("light");
    expect(readConfig(script({ ...base, "data-theme": "system" }))?.theme).toBe("system");
    expect(readConfig(script({ ...base, "data-theme": "sepia" }))?.theme).toBe("dark");
  });

  it("reads data-locale and ?locale= query param", () => {
    const base = { "data-project": "pk_a", "data-endpoint": "e" };
    expect(readConfig(script(base))?.locale).toBeUndefined();
    expect(readConfig(script({ ...base, "data-locale": "es-MX" }))?.locale).toBe("es-MX");
    expect(readConfig(script({ ...base, "data-locale": "   " }))?.locale).toBeUndefined();
    expect(
      readConfig(script({ src: "https://app.tellfix.app/widget.js?project=pk_a&endpoint=e&locale=fr" }))?.locale,
    ).toBe("fr");
  });

  it('maps data-mode="mount" to the manual trigger, with mount and position', () => {
    const cfg = readConfig(
      script({
        "data-project": "pk_a",
        "data-endpoint": "e",
        "data-mode": "mount",
        "data-mount": "#trigger",
        "data-position": "top-left",
      }),
    );
    expect(cfg?.trigger).toBe("manual");
    expect(cfg?.mount).toBe("#trigger");
    expect(cfg?.position).toBe("top-left");
  });

  it("falls back to bottom-right on an unknown position", () => {
    const cfg = readConfig(script({ "data-project": "pk_a", "data-endpoint": "e", "data-position": "middle" }));
    expect(cfg?.position).toBe("bottom-right");
  });

  it("returns null when project key or endpoint is missing", () => {
    expect(readConfig(script({ "data-endpoint": "e" }))).toBeNull();
    expect(readConfig(script({ "data-project": "pk_a" }))).toBeNull();
    expect(readConfig(null)).toBeNull();
  });
});

describe("readConfig from the script's URL", () => {
  const src = (query: string) => `https://app.tellfix.app/widget.js?${query}`;
  const ingest = encodeURIComponent("https://app.tellfix.app/ingest");

  it("reads every setting from the query string when the tag has no attributes", () => {
    const cfg = readConfig(
      script({
        src: src(
          `project=pk_url&endpoint=${ingest}&mode=mount&mount=${encodeURIComponent("#help .report")}` +
            "&position=top-left&theme=system&feature-requests=off&network=off&console=all",
        ),
      }),
    );
    expect(cfg).toEqual({
      projectKey: "pk_url",
      endpoint: "https://app.tellfix.app/ingest",
      trigger: "manual",
      mount: "#help .report",
      position: "top-left",
      theme: "system",
      featureRequests: false,
      network: false,
      console: "all",
      draggable: true,
      shortcuts: true,
      optIn: false,
      optInLink: true,
      commentsForAgent: true,
      actions: true,
      sentry: true,
    });
  });

  it("defaults what the query string leaves out, as the attributes do", () => {
    expect(readConfig(script({ src: src(`project=pk_url&endpoint=${ingest}`) }))).toEqual({
      projectKey: "pk_url",
      endpoint: "https://app.tellfix.app/ingest",
      trigger: "floating",
      mount: undefined,
      position: "bottom-right",
      theme: "dark",
      featureRequests: true,
      network: true,
      console: "warn",
      draggable: true,
      shortcuts: true,
      optIn: false,
      optInLink: true,
      commentsForAgent: true,
      actions: true,
      sentry: true,
    });
  });

  it("falls back on an unknown position or theme in the URL", () => {
    const cfg = readConfig(script({ src: src(`project=pk_a&endpoint=e&position=middle&theme=sepia`) }));
    expect(cfg).toMatchObject({ position: "bottom-right", theme: "dark" });
  });

  it("lets an attribute win over the same setting in the URL, and fills the rest from the URL", () => {
    const cfg = readConfig(
      script({
        src: src(`project=pk_url&endpoint=${ingest}&position=top-left&theme=light`),
        "data-project": "pk_attr",
        "data-theme": "system",
      }),
    );
    expect(cfg).toMatchObject({
      projectKey: "pk_attr",
      endpoint: "https://app.tellfix.app/ingest",
      position: "top-left",
      theme: "system",
    });
  });

  it("returns null when neither the attributes nor the URL name the project and endpoint", () => {
    expect(readConfig(script({ src: "https://app.tellfix.app/widget.js" }))).toBeNull();
    expect(readConfig(script({ src: src("project=pk_a") }))).toBeNull();
    expect(readConfig(script({ src: src(`endpoint=${ingest}`) }))).toBeNull();
    expect(readConfig(script({ src: "http://[bad" }))).toBeNull();
  });

  it("finds a tag configured either way when document.currentScript can't", () => {
    document.body.innerHTML = `
      <script src="https://example.com/other.js?project=theirs"></script>
      <script src="${src(`project=pk_url&endpoint=${ingest}`)}"></script>`;
    expect(document.querySelector<HTMLScriptElement>(SCRIPT_SELECTOR)?.src).toContain("project=pk_url");
    document.body.innerHTML = `<script data-project="pk_a" data-endpoint="e"></script>`;
    expect(document.querySelector<HTMLScriptElement>(SCRIPT_SELECTOR)?.dataset.project).toBe("pk_a");
    document.body.innerHTML = "";
  });
});

describe("triggerAction", () => {
  it("opens the chooser for open or a bare attribute, and starts a known mode", () => {
    expect(triggerAction("")).toBe("open");
    expect(triggerAction("open")).toBe("open");
    expect(triggerAction("feature")).toBe("feature");
    expect(triggerAction("screenshot")).toBe("screenshot");
    expect(triggerAction("record")).toBe("record");
  });

  it("does nothing for an unknown value or a missing attribute", () => {
    expect(triggerAction("bug")).toBeNull();
    expect(triggerAction(undefined)).toBeNull();
  });
});
