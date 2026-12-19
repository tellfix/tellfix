import { describe, expect, it } from "vitest";

import {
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
  it("offers the web snippet alone until a native SDK ships", () => {
    const tabs = installTabs();
    expect(tabs.map((tab) => tab.platform)).toEqual(["web"]);
    expect(tabs[0]!.code("pk_abc", "https://x/ingest")).toBe(snippetFor("pk_abc", "https://x/ingest"));
  });

  it("keeps a platform hidden until its SDK has shipped", () => {
    const ios: InstallTab = { platform: "ios", label: "iOS", file: "App.swift", shipped: false, code: () => "" };
    expect(installTabs([...installTabs(), ios]).map((tab) => tab.platform)).toEqual(["web"]);
    expect(installTabs([...installTabs(), { ...ios, shipped: true }]).map((tab) => tab.platform)).toEqual([
      "web",
      "ios",
    ]);
  });

  it("counts a native SDK as shipped only once its tab is", () => {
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
