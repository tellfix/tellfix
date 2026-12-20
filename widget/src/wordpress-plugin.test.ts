// The WordPress plugin (integrations/wordpress) prints this widget's script
// tag from its settings. These hold what it prints to what readConfig() reads:
// every attribute it sets, and every value its settings page offers.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readConfig } from "./lib/config.ts";

const read = (path: string) => readFileSync(new URL(`../../integrations/wordpress/${path}`, import.meta.url), "utf8");
const OUTPUT = read("includes/class-tellfix-output.php");
const SETTINGS = read("includes/class-tellfix-settings.php");
const CONFIG = readFileSync(new URL("./lib/config.ts", import.meta.url), "utf8");

/** The `data-*` names the plugin's attributes() sets. */
const printed = [...new Set([...OUTPUT.matchAll(/'(data-[a-z-]+)'/g)].map((m) => m[1] ?? ""))];

/** A PHP `const NAME = array( 'a', 'b' );` list from the settings class. */
function phpList(name: string): string[] {
  const list = SETTINGS.match(new RegExp(`const ${name}\\s*=\\s*array\\(([^)]*)\\)`))?.[1];
  expect(list, name).toBeDefined();
  return [...(list ?? "").matchAll(/'([^']+)'/g)].map((m) => m[1] ?? "");
}

/** A PHP string constant from the settings class. */
function phpString(name: string): string {
  return SETTINGS.match(new RegExp(`const ${name}\\s*=\\s*'([^']+)'`))?.[1] ?? "";
}

function tag(attrs: Record<string, string>): HTMLScriptElement {
  const s = document.createElement("script");
  for (const [k, v] of Object.entries({ "data-project": "pk_a", "data-endpoint": "e", ...attrs })) s.setAttribute(k, v);
  return s;
}

describe("the WordPress plugin's script tag", () => {
  it("sets only attributes readConfig() reads", () => {
    expect(printed.sort()).toEqual([
      "data-endpoint",
      "data-feature-requests",
      "data-mode",
      "data-mount",
      "data-position",
      "data-project",
      "data-theme",
    ]);
    for (const attr of printed) {
      const key = attr.slice("data-".length).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      const name = attr.slice("data-".length);
      expect(CONFIG.includes(`get("${name}")`) || CONFIG.includes(`dataset.${key}`), attr).toBe(true);
    }
  });

  it("loads the hosted widget and sends to the hosted ingest", () => {
    expect(phpString("SCRIPT_URL")).toBe("https://app.tellfix.app/widget.js");
    expect(phpString("ENDPOINT")).toBe("https://app.tellfix.app/ingest");
    const config = readConfig(tag({ "data-project": "pk_live", "data-endpoint": phpString("ENDPOINT") }));
    expect(config).toMatchObject({ projectKey: "pk_live", endpoint: "https://app.tellfix.app/ingest" });
  });

  it("offers every position and theme the widget takes, and no other", () => {
    const positions = phpList("POSITIONS");
    expect(positions.length).toBe(4);
    for (const position of positions) expect(readConfig(tag({ "data-position": position }))?.position).toBe(position);

    const themes = phpList("THEMES");
    expect(themes.length).toBe(3);
    for (const theme of themes) expect(readConfig(tag({ "data-theme": theme }))?.theme).toBe(theme);
  });

  it("turns feature requests on and off with the values it prints", () => {
    expect(OUTPUT).toContain("? 'on' : 'off'");
    expect(readConfig(tag({ "data-feature-requests": "on" }))?.featureRequests).toBe(true);
    expect(readConfig(tag({ "data-feature-requests": "off" }))?.featureRequests).toBe(false);
  });

  it("hides the floating button for the site's own one", () => {
    expect(OUTPUT).toContain("$attributes['data-mode'] = 'mount';");
    const config = readConfig(tag({ "data-mode": "mount", "data-mount": "#report" }));
    expect(config).toMatchObject({ trigger: "manual", mount: "#report" });
  });

  it("checks keys the way the dashboard hands them out", () => {
    const pattern = SETTINGS.match(/const KEY_PATTERN = '\/(.+)\/';/)?.[1];
    expect(pattern).toBeDefined();
    const key = new RegExp(pattern ?? "$^");
    expect(key.test("pk_AbC-12_x")).toBe(true);
    expect(key.test("sk_abc")).toBe(false);
  });
});
