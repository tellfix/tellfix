import { describe, expect, it } from "vitest";

import {
  angularSnippetFor,
  CLOUD_ENDPOINT,
  cmsProviders,
  EARLY_SNIPPET_HASH,
  EARLY_TAG,
  FEATURE_BUTTON_SNIPPET,
  gtmSnippetFor,
  installTabs,
  nativeSdkShipped,
  reactSnippetFor,
  snippetFor,
  svelteSnippetFor,
  vueSnippetFor,
  WIDGET_SRC,
  type InstallTab,
  type WidgetSnippetOptions,
} from "./snippet";

describe("snippetFor", () => {
  it("builds a bare script tag scoped to the project key and endpoint by default", () => {
    const snippet = snippetFor("pk_abc123", "https://api.example.com/ingest");
    expect(snippet).toBe(
      `<script src="${WIDGET_SRC}" data-project="pk_abc123" data-endpoint="https://api.example.com/ingest"></script>`,
    );
  });

  it("emits non-default data-* attributes matching widget/src/lib/config.ts", () => {
    const options: WidgetSnippetOptions = {
      position: "top-left",
      theme: "light",
      trigger: "manual",
      featureRequests: false,
      network: false,
      console: "all",
    };
    const snippet = snippetFor("pk_abc123", CLOUD_ENDPOINT, options);
    const script = new DOMParser().parseFromString(snippet, "text/html").querySelector("script");
    expect(script?.getAttribute("data-project")).toBe("pk_abc123");
    expect(script?.getAttribute("data-endpoint")).toBe(CLOUD_ENDPOINT);
    expect(script?.getAttribute("data-position")).toBe("top-left");
    expect(script?.getAttribute("data-theme")).toBe("light");
    expect(script?.getAttribute("data-mode")).toBe("mount");
    expect(snippet).toContain('data-tellfix="open"');
    expect(script?.getAttribute("data-feature-requests")).toBe("off");
    expect(script?.getAttribute("data-network")).toBe("off");
    expect(script?.getAttribute("data-console")).toBe("all");
  });
});

describe("framework SDK snippet generators", () => {
  it("omits endpoint for Tellfix Cloud and includes it for self-hosted servers", () => {
    const cloudReact = reactSnippetFor("pk_abc", CLOUD_ENDPOINT);
    expect(cloudReact).toContain('import { Tellfix } from "@tellfix/web/react";');
    expect(cloudReact).toContain('<Tellfix projectKey="pk_abc" />');
    expect(cloudReact).not.toContain("endpoint=");

    const selfHostedReact = reactSnippetFor("pk_abc", "https://feedback.acme.dev/ingest");
    expect(selfHostedReact).toContain('endpoint="https://feedback.acme.dev/ingest"');

    const cloudVue = vueSnippetFor("pk_abc", CLOUD_ENDPOINT);
    expect(cloudVue).toContain('import { Tellfix } from "@tellfix/web/vue";');
    expect(cloudVue).toContain('<Tellfix project-key="pk_abc" />');
    expect(cloudVue).not.toContain("endpoint=");
    expect(cloudVue).not.toContain("useTellfix");

    const selfHostedVue = vueSnippetFor("pk_abc", "https://feedback.acme.dev/ingest");
    expect(selfHostedVue).toContain('endpoint="https://feedback.acme.dev/ingest"');

    const cloudSvelte = svelteSnippetFor("pk_abc", CLOUD_ENDPOINT);
    expect(cloudSvelte).toContain('import { initTellfix } from "@tellfix/web/svelte";');
    expect(cloudSvelte).toContain('initTellfix({ projectKey: "pk_abc" });');
    expect(cloudSvelte).not.toContain("endpoint:");
    expect(cloudSvelte).not.toContain("useTellfix");

    const selfHostedSvelte = svelteSnippetFor("pk_abc", "https://feedback.acme.dev/ingest");
    expect(selfHostedSvelte).toContain('endpoint: "https://feedback.acme.dev/ingest"');

    const cloudAngular = angularSnippetFor("pk_abc", CLOUD_ENDPOINT);
    expect(cloudAngular).toContain('import { provideTellfix } from "@tellfix/web/angular";');
    expect(cloudAngular).toContain('provideTellfix({ projectKey: "pk_abc" })');
    expect(cloudAngular).not.toContain("endpoint:");
    expect(cloudAngular).not.toContain("injectTellfix");

    const selfHostedAngular = angularSnippetFor("pk_abc", "https://feedback.acme.dev/ingest");
    expect(selfHostedAngular).toContain('endpoint: "https://feedback.acme.dev/ingest"');
  });

  it("maps widget options to React, Vue, Svelte, and Angular SDK snippets", () => {
    const custom: WidgetSnippetOptions = {
      position: "bottom-left",
      theme: "system",
      trigger: "manual",
      featureRequests: false,
      network: false,
      console: "all",
    };

    const reactCode = reactSnippetFor("pk_abc", CLOUD_ENDPOINT, custom);
    expect(reactCode).toContain('position="bottom-left"');
    expect(reactCode).toContain('theme="system"');
    expect(reactCode).toContain('trigger="manual"');
    expect(reactCode).toContain("const { open } = useTellfix()");
    expect(reactCode).toContain("onClick={open}");
    expect(reactCode).toContain("featureRequests={false}");
    expect(reactCode).toContain('trail={{ network: false, console: "all" }}');

    const vueCode = vueSnippetFor("pk_abc", CLOUD_ENDPOINT, custom);
    expect(vueCode).toContain('import { Tellfix, useTellfix } from "@tellfix/web/vue";');
    expect(vueCode).toContain('project-key="pk_abc"');
    expect(vueCode).toContain('position="bottom-left"');
    expect(vueCode).toContain('theme="system"');
    expect(vueCode).toContain('trigger="manual"');
    expect(vueCode).toContain(':feature-requests="false"');
    expect(vueCode).toContain(":trail=\"{ network: false, console: 'all' }\"");
    expect(vueCode).toContain("const tellfix = useTellfix();");
    expect(vueCode).toContain('@click="tellfix.open()"');

    const svelteCode = svelteSnippetFor("pk_abc", CLOUD_ENDPOINT, custom);
    expect(svelteCode).toContain('import { initTellfix, useTellfix } from "@tellfix/web/svelte";');
    expect(svelteCode).toContain('position: "bottom-left"');
    expect(svelteCode).toContain('theme: "system"');
    expect(svelteCode).toContain('trigger: "manual"');
    expect(svelteCode).toContain("featureRequests: false");
    expect(svelteCode).toContain('trail: { network: false, console: "all" }');
    expect(svelteCode).toContain("const tellfix = useTellfix();");
    expect(svelteCode).toContain("onclick={() => tellfix.open()}");

    const angularCode = angularSnippetFor("pk_abc", CLOUD_ENDPOINT, custom);
    expect(angularCode).toContain('import { provideTellfix } from "@tellfix/web/angular";');
    expect(angularCode).toContain('import { injectTellfix } from "@tellfix/web/angular";');
    expect(angularCode).toContain('position: "bottom-left"');
    expect(angularCode).toContain('theme: "system"');
    expect(angularCode).toContain('trigger: "manual"');
    expect(angularCode).toContain("featureRequests: false");
    expect(angularCode).toContain('trail: { network: false, console: "all" }');
    expect(angularCode).toContain("protected readonly tellfix = injectTellfix();");
    expect(angularCode).toContain('(click)="tellfix.open()"');
  });
});

describe("FEATURE_BUTTON_SNIPPET", () => {
  it("marks the button with the attribute the widget listens for", () => {
    const button = new DOMParser().parseFromString(FEATURE_BUTTON_SNIPPET, "text/html").querySelector("button");
    expect(button?.dataset.tellfix).toBe("feature");
  });
});

describe("snippets for a file the app already has", () => {
  it("say to keep what the root component or app config holds", () => {
    for (const trigger of ["floating", "manual"] as const) {
      expect(vueSnippetFor("pk_abc", CLOUD_ENDPOINT, { trigger })).toContain(
        "keep what it renders, such as <NuxtPage />",
      );
      expect(svelteSnippetFor("pk_abc", CLOUD_ENDPOINT, { trigger })).toContain(
        "keep what it renders: {@render children()}",
      );
      expect(angularSnippetFor("pk_abc", CLOUD_ENDPOINT, { trigger })).toContain("next to the providers it has");
    }
  });
});

describe("installTabs", () => {
  it("offers all shipped channels on both cloud and self-hosted servers", () => {
    const expectedLabels = [
      "HTML Script",
      "React & Next.js",
      "Vue & Nuxt",
      "Svelte & SvelteKit",
      "Angular",
      "CLI",
      "CMS & Tag Managers",
      "Browser Extension",
      "iOS",
      "Android",
      "React Native & Expo",
      "Flutter",
    ];
    expect(installTabs().map((tab) => tab.label)).toEqual(expectedLabels);
    expect(installTabs(undefined, "https://feedback.acme.dev/ingest").map((tab) => tab.label)).toEqual(expectedLabels);
  });

  it("gives the published CLI, by project id, with --url only for a self-hosted server", () => {
    const cli = installTabs().find((tab) => tab.platform === "cli");
    expect(cli).toBeDefined();
    expect(cli?.code("pk_abc", CLOUD_ENDPOINT, "0b6f-id")).toBe(
      "npx -y @tellfix/cli login\nnpx -y @tellfix/cli init --project 0b6f-id",
    );
    expect(cli?.code("pk_abc", "https://feedback.acme.dev/ingest", "0b6f-id")).toBe(
      "npx -y @tellfix/cli login --url https://feedback.acme.dev\n" +
        "npx -y @tellfix/cli init --project 0b6f-id --url https://feedback.acme.dev",
    );
    expect(cli?.code("pk_abc", CLOUD_ENDPOINT)).toBe("npx -y @tellfix/cli login\nnpx -y @tellfix/cli init");
  });

  it("gives GTM a Custom HTML tag that loads widget.js configured by its URL including options", () => {
    const html = gtmSnippetFor("pk_abc", "https://feedback.acme.dev/ingest", {
      position: "top-right",
      theme: "light",
      trigger: "manual",
      featureRequests: false,
      network: false,
      console: "all",
    });
    const scripts = new DOMParser().parseFromString(html, "text/html").querySelectorAll("script");
    expect(scripts).toHaveLength(1);
    expect(html).toContain('data-tellfix="open"');
    const built = /tag\.src = "([^"]+)" \+ encodeURIComponent\("([^"]+)"\);/.exec(scripts[0]?.textContent ?? "");
    expect(built).not.toBeNull();
    const src = new URL((built?.[1] ?? "") + encodeURIComponent(built?.[2] ?? ""));
    expect(`${src.origin}${src.pathname}`).toBe(WIDGET_SRC);
    expect(src.searchParams.get("project")).toBe("pk_abc");
    expect(src.searchParams.get("endpoint")).toBe("https://feedback.acme.dev/ingest");
    expect(src.searchParams.get("position")).toBe("top-right");
    expect(src.searchParams.get("theme")).toBe("light");
    expect(src.searchParams.get("mode")).toBe("mount");
    expect(src.searchParams.get("feature-requests")).toBe("off");
    expect(src.searchParams.get("network")).toBe("off");
    expect(src.searchParams.get("console")).toBe("all");
    expect(scripts[0]?.textContent).toContain("document.head.appendChild(tag);");
  });

  it("offers WordPress in CMS providers on cloud only, while keeping GTM, Shopify, and Segment everywhere", () => {
    expect(cmsProviders(CLOUD_ENDPOINT).map((p) => p.id)).toEqual(["gtm", "shopify", "wordpress", "segment"]);
    expect(cmsProviders("https://feedback.acme.dev/ingest").map((p) => p.id)).toEqual(["gtm", "shopify", "segment"]);

    const wordpress = cmsProviders(CLOUD_ENDPOINT).find((p) => p.id === "wordpress");
    expect(wordpress?.code("pk_abc", CLOUD_ENDPOINT)).toContain("https://tellfix.app/downloads/tellfix-wordpress.zip");
    expect(wordpress?.code("pk_abc", CLOUD_ENDPOINT)).toContain("pk_abc");
  });

  it("uses the Analytics.js tag without requiring a Segment catalog entry", () => {
    const endpoint = "https://feedback.acme.dev/ingest";
    const segment = cmsProviders(endpoint).find((p) => p.id === "segment");
    const code = segment?.code("pk_abc", endpoint, { trigger: "manual" });
    expect(code).toContain("Analytics.js");
    expect(code).not.toContain("Web (Actions)");
    expect(code).toContain(snippetFor("pk_abc", endpoint, { trigger: "manual" }));
  });

  it("targets self-hosted extension builds at the server root", () => {
    const extension = installTabs().find((tab) => tab.platform === "extension");
    const cloud = extension?.code("pk_abc", CLOUD_ENDPOINT);
    expect(cloud).not.toContain("TELLFIX_API_URL");
    expect(cloud).toContain("Safari is in testing");
    const code = extension?.code("pk_abc", "https://feedback.acme.dev/ingest");
    expect(code).toContain('TELLFIX_API_URL="https://feedback.acme.dev" pnpm -F @tellfix/extension build');
    expect(code).toContain("extension/dist/chrome");
    expect(code).toContain("extension/dist/firefox/manifest.json");
    expect(code).toContain('TELLFIX_API_URL="https://feedback.acme.dev" pnpm -F @tellfix/extension build:safari');
  });

  it("keeps a platform hidden until its SDK has shipped", () => {
    const android: InstallTab = {
      platform: "android",
      label: "Android",
      file: "App.kt",
      shipped: false,
      code: () => "",
    };
    const base = installTabs().map((tab) => tab.platform);
    expect(installTabs([...installTabs(), android]).map((tab) => tab.platform)).toEqual(base);
    expect(installTabs([...installTabs(), { ...android, shipped: true }]).map((tab) => tab.platform)).toEqual([
      ...base,
      "android",
    ]);
  });

  it("counts a native SDK as shipped only once a native mobile tab is shipped", () => {
    const ios: InstallTab = { platform: "ios", label: "iOS", file: "App.swift", shipped: false, code: () => "" };
    expect(nativeSdkShipped()).toBe(true);
    expect(nativeSdkShipped([ios])).toBe(false);
    expect(nativeSdkShipped([{ ...ios, shipped: true }])).toBe(true);
  });
});

describe("EARLY_TAG", () => {
  it("is one inline classic script, whose text is what the CSP hash allows", async () => {
    const scripts = new DOMParser()
      .parseFromString(`<head>${EARLY_TAG}</head>`, "text/html")
      .querySelectorAll("script");
    expect(scripts).toHaveLength(1);
    const script = scripts[0];
    expect(script?.getAttributeNames()).toEqual([]);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script?.textContent ?? ""));
    expect(EARLY_SNIPPET_HASH).toBe(`'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`);
  });
});
