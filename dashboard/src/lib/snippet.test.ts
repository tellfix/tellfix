import { describe, expect, it } from "vitest";

import {
  CLOUD_ENDPOINT,
  EARLY_SNIPPET_HASH,
  EARLY_TAG,
  FEATURE_BUTTON_SNIPPET,
  installTabs,
  nativeSdkShipped,
  snippetFor,
  WIDGET_SRC,
  type InstallTab,
} from "./snippet";

describe("snippetFor", () => {
  it("builds a script tag scoped to the project key and endpoint", () => {
    const snippet = snippetFor("pk_abc123", "https://api.example.com/ingest");
    expect(snippet).toBe(
      `<script src="${WIDGET_SRC}" data-project="pk_abc123" data-endpoint="https://api.example.com/ingest"></script>`,
    );
  });
});

describe("FEATURE_BUTTON_SNIPPET", () => {
  it("marks the button with the attribute the widget listens for", () => {
    const button = new DOMParser().parseFromString(FEATURE_BUTTON_SNIPPET, "text/html").querySelector("button");
    expect(button?.dataset.tellfix).toBe("feature");
  });
});

describe("installTabs", () => {
  it("offers the channels a customer can install today, HTML first", () => {
    const tabs = installTabs();
    expect(tabs.map((tab) => tab.label)).toEqual(["HTML", "CLI", "WordPress", "Shopify", "GTM"]);
    const code = (platform: string, endpoint = CLOUD_ENDPOINT, id?: string) =>
      tabs.find((tab) => tab.platform === platform)?.code("pk_abc", endpoint, id);
    expect(code("web")).toBe(snippetFor("pk_abc", CLOUD_ENDPOINT));
    // Until the app is on the Shopify App Store, the tag goes in the theme.
    expect(code("shopify")).toBe(snippetFor("pk_abc", CLOUD_ENDPOINT));
    expect(code("wordpress")).toContain("https://tellfix.app/downloads/tellfix-wordpress.zip");
    expect(code("wordpress")).toContain("pk_abc");
  });

  it("gives the published CLI, by project id, with --url only for a self-hosted server", () => {
    const cli = installTabs().find((tab) => tab.platform === "cli")!;
    expect(cli.code("pk_abc", CLOUD_ENDPOINT, "0b6f-id")).toBe(
      "npx -y @tellfix/cli login\nnpx -y @tellfix/cli init --project 0b6f-id",
    );
    expect(cli.code("pk_abc", "https://feedback.acme.dev/ingest", "0b6f-id")).toBe(
      "npx -y @tellfix/cli login --url https://feedback.acme.dev\n" +
        "npx -y @tellfix/cli init --project 0b6f-id --url https://feedback.acme.dev",
    );
    expect(cli.code("pk_abc", CLOUD_ENDPOINT)).toBe("npx -y @tellfix/cli login\nnpx -y @tellfix/cli init");
  });

  it("gives GTM a Custom HTML tag that loads widget.js configured by its URL", () => {
    const gtm = installTabs().find((tab) => tab.platform === "gtm")!;
    const html = gtm.code("pk_abc", "https://feedback.acme.dev/ingest");
    const scripts = new DOMParser().parseFromString(html, "text/html").querySelectorAll("script");
    expect(scripts).toHaveLength(1);
    // The address it builds: a literal, then the endpoint through encodeURIComponent.
    const built = /tag\.src = "([^"]+)" \+ encodeURIComponent\("([^"]+)"\);/.exec(scripts[0]?.textContent ?? "");
    expect(built).not.toBeNull();
    const src = new URL(built![1]! + encodeURIComponent(built![2]!));
    expect(`${src.origin}${src.pathname}`).toBe(WIDGET_SRC);
    expect(src.searchParams.get("project")).toBe("pk_abc");
    expect(src.searchParams.get("endpoint")).toBe("https://feedback.acme.dev/ingest");
    expect(scripts[0]?.textContent).toContain("document.head.appendChild(tag);");
  });

  it("leaves hosted-only channels out for a self-hosted server", () => {
    const labels = installTabs(undefined, "https://feedback.acme.dev/ingest").map((tab) => tab.label);
    expect(labels).toEqual(["HTML", "CLI", "Shopify", "GTM"]);
  });

  it("keeps a platform hidden until its SDK has shipped", () => {
    const ios: InstallTab = { platform: "ios", label: "iOS", file: "App.swift", shipped: false, code: () => "" };
    const base = installTabs().map((tab) => tab.platform);
    expect(installTabs([...installTabs(), ios]).map((tab) => tab.platform)).toEqual(base);
    expect(installTabs([...installTabs(), { ...ios, shipped: true }]).map((tab) => tab.platform)).toEqual([
      ...base,
      "ios",
    ]);
  });

  it("counts a native SDK as shipped only once a native mobile tab is shipped", () => {
    const ios: InstallTab = { platform: "ios", label: "iOS", file: "App.swift", shipped: false, code: () => "" };
    expect(nativeSdkShipped()).toBe(false);
    expect(nativeSdkShipped([...installTabs(), ios])).toBe(false);
    expect(nativeSdkShipped([...installTabs(), { ...ios, shipped: true }])).toBe(true);
  });
});

describe("EARLY_TAG", () => {
  it("is one inline classic script, whose text is what the CSP hash allows", async () => {
    const scripts = new DOMParser()
      .parseFromString(`<head>${EARLY_TAG}</head>`, "text/html")
      .querySelectorAll("script");
    expect(scripts).toHaveLength(1);
    const script = scripts[0]!;
    expect(script.getAttributeNames()).toEqual([]);
    // A browser hashes the script's text as it stands between the tags.
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script.textContent ?? ""));
    expect(EARLY_SNIPPET_HASH).toBe(`'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`);
  });
});
