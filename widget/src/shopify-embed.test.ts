// The Shopify app's embed block (integrations/shopify) prints this widget's
// script tag from its settings. These render the block with LiquidJS, as
// Shopify would with the same objects, and hold what it prints to what
// readConfig() reads: every attribute it sets, every value its settings
// offer, who it shows the widget to, and what it tells window.Tellfix.
import { readFileSync } from "node:fs";
import { Liquid } from "liquidjs";
import { describe, expect, it, vi } from "vitest";
import { readConfig } from "./lib/config.ts";

const SOURCE = readFileSync(
  new URL("../../integrations/shopify/extensions/tellfix-embed/blocks/tellfix.liquid", import.meta.url),
  "utf8",
);
const CONFIG = readFileSync(new URL("./lib/config.ts", import.meta.url), "utf8");

const SCHEMA_TAG = /{%\s*schema\s*%}([\s\S]*?){%\s*endschema\s*%}/;

interface Setting {
  type: string;
  id: string;
  default?: unknown;
  options?: Array<{ value: string }>;
}
const SCHEMA = JSON.parse(SOURCE.match(SCHEMA_TAG)?.[1] ?? "{}") as {
  name: string;
  target: string;
  settings: Setting[];
};

const setting = (id: string) => SCHEMA.settings.find((s) => s.id === id);
const DEFAULTS = Object.fromEntries(SCHEMA.settings.map((s) => [s.id, s.default]));

// Shopify renders the schema tag as nothing; LiquidJS doesn't know it.
const template = new Liquid().parse(SOURCE.replace(SCHEMA_TAG, ""));

const KEY = "pk_shopKey-123";

interface Scope {
  key?: string | null;
  settings?: Record<string, unknown>;
  customer?: Record<string, unknown> | null;
  request?: Record<string, unknown>;
}

/** What Shopify would print for this block, in a page's <body>. */
async function render({ key = KEY, settings = {}, customer = null, request = {} }: Scope = {}): Promise<HTMLElement> {
  const html = await new Liquid().render(template, {
    app: { metafields: { tellfix: key === null ? {} : { project_key: { value: key } } } },
    block: { settings: { ...DEFAULTS, ...settings } },
    customer,
    request: { design_mode: false, visual_preview_mode: false, ...request },
    shop: { permanent_domain: "demo-store.myshopify.com" },
    template: { name: "product", suffix: null },
  });
  const box = document.createElement("div");
  box.innerHTML = html;
  return box;
}

function widgetTag(box: HTMLElement): HTMLScriptElement | null {
  return box.querySelector<HTMLScriptElement>("script[src]");
}

/** Runs the block's inline script as the page would, against a stand-in
 *  window.Tellfix, and returns what it was told. */
function runInline(box: HTMLElement) {
  const inline = box.querySelector<HTMLScriptElement>("script[data-tellfix-shopify]");
  if (!inline) throw new Error("no inline script");
  const tellfix = { setFields: vi.fn(), identify: vi.fn() };
  const fakeDocument = {
    currentScript: inline,
    addEventListener: (_type: string, listener: () => void) => listener(),
  };
  // eslint-disable-next-line no-new-func, typescript/no-implied-eval -- the block's own inline script, run against a stand-in document and window
  new Function("document", "window", inline.textContent ?? "")(fakeDocument, { Tellfix: tellfix });
  return tellfix;
}

const customer = { id: 7, name: "Chloe Martin", email: "chloe@example.com" };

describe("the Shopify app embed", () => {
  it("is an app embed Shopify puts before </body>", () => {
    expect(SCHEMA.target).toBe("body");
    expect(SCHEMA.name.length).toBeLessThan(25);
  });

  it("prints the hosted widget with the key from the app's metafield", async () => {
    const tag = widgetTag(await render());
    expect(tag?.getAttribute("src")).toBe("https://app.tellfix.app/widget.js");
    expect(tag?.hasAttribute("defer")).toBe(true);
    expect(readConfig(tag)).toMatchObject({
      projectKey: KEY,
      endpoint: "https://app.tellfix.app/ingest",
      position: "bottom-right",
      theme: "system",
      featureRequests: true,
    });
  });

  it("prints nothing until a project is chosen", async () => {
    expect((await render({ key: null })).innerHTML.trim()).toBe("");
    expect((await render({ key: "" })).innerHTML.trim()).toBe("");
  });

  it("sets only attributes readConfig() reads", async () => {
    const tag = widgetTag(await render());
    const printed = (tag?.getAttributeNames() ?? []).filter((name) => name.startsWith("data-")).sort();
    expect(printed).toEqual(["data-endpoint", "data-feature-requests", "data-position", "data-project", "data-theme"]);
    for (const attr of printed) {
      const key = attr.slice("data-".length).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      const name = attr.slice("data-".length);
      expect(CONFIG.includes(`get("${name}")`) || CONFIG.includes(`dataset.${key}`), attr).toBe(true);
    }
  });

  it("offers every position and theme the widget takes, and no other", async () => {
    const positions = setting("position")?.options?.map((o) => o.value) ?? [];
    expect(positions.length).toBe(4);
    for (const position of positions) {
      expect(readConfig(widgetTag(await render({ settings: { position } })))?.position).toBe(position);
    }
    const themes = setting("theme")?.options?.map((o) => o.value) ?? [];
    expect(themes.length).toBe(3);
    for (const theme of themes) {
      expect(readConfig(widgetTag(await render({ settings: { theme } })))?.theme).toBe(theme);
    }
  });

  it("turns feature requests off", async () => {
    const tag = widgetTag(await render({ settings: { feature_requests: false } }));
    expect(tag?.dataset.featureRequests).toBe("off");
    expect(readConfig(tag)?.featureRequests).toBe(false);
  });

  it("shows the widget to everyone, to signed-in customers, or only in the theme editor", async () => {
    expect(setting("visibility")?.options?.map((o) => o.value)).toEqual(["everyone", "customers", "editor"]);
    expect(DEFAULTS.visibility).toBe("everyone");

    const customers = { visibility: "customers" };
    expect(widgetTag(await render({ settings: customers }))).toBeNull();
    expect(widgetTag(await render({ settings: customers, customer }))).not.toBeNull();

    const editor = { visibility: "editor" };
    expect(widgetTag(await render({ settings: editor, customer }))).toBeNull();
    expect(widgetTag(await render({ settings: editor, request: { design_mode: true } }))).not.toBeNull();
    expect(widgetTag(await render({ settings: editor, request: { visual_preview_mode: true } }))).not.toBeNull();
  });

  it("tells the widget the store and template, and when it is in the theme editor", async () => {
    expect(runInline(await render()).setFields).toHaveBeenCalledWith([
      { label: "Shop", value: "demo-store.myshopify.com" },
      { label: "Template", value: "product" },
    ]);
    const inEditor = runInline(await render({ request: { design_mode: true } }));
    expect(inEditor.setFields.mock.calls[0]?.[0]).toContainEqual({ label: "Theme editor", value: "Yes" });
  });

  it("sends who a signed-in customer is only when the merchant turns it on", async () => {
    expect(DEFAULTS.identify).toBe(false);
    const off = await render({ customer });
    expect(off.innerHTML).not.toContain("chloe@example.com");
    expect(runInline(off).identify).not.toHaveBeenCalled();

    const on = runInline(await render({ customer, settings: { identify: true } }));
    expect(on.identify).toHaveBeenCalledWith({ id: "7", name: "Chloe Martin", email: "chloe@example.com" });

    // On, with no one signed in: nobody to name.
    expect(runInline(await render({ settings: { identify: true } })).identify).not.toHaveBeenCalled();
  });

  it("keeps a customer's name from breaking out of its attribute", async () => {
    const name = `"><script>alert(1)</script><img src=x onerror=alert(2)>`;
    const box = await render({ customer: { ...customer, name }, settings: { identify: true } });
    expect(box.querySelectorAll("script")).toHaveLength(2);
    expect(box.querySelector("img")).toBeNull();
    expect(runInline(box).identify).toHaveBeenCalledWith({ id: "7", name, email: "chloe@example.com" });
  });
});
