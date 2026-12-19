import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { BackendModule, CapturedMetadata, Issue } from "@tellfix/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "../lib/api";
import { forgetIssue, prefetchIssue } from "../lib/issue-cache";
import { ModulesContext } from "../lib/modules";
import { IssueDetailPane } from "./IssueDetailPane";
import { TooltipProvider } from "./ui/tooltip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NO_MODULES: ReadonlySet<BackendModule> = new Set();
const roots: Root[] = [];
const cachedIds: string[] = [];

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  cachedIds.splice(0).forEach((id) => forgetIssue(id));
  vi.restoreAllMocks();
});

function makeIssue(id: string, url: string, metadataOverrides: Partial<CapturedMetadata> = {}): Issue {
  return {
    id,
    projectId: "proj-1",
    createdAt: "2026-07-24T10:00:00.000Z",
    status: "new",
    priority: "none",
    kind: "bug",
    text: "Header link report",
    metadata: {
      url,
      title: "Checkout",
      viewport: { width: 1280, height: 720 },
      devicePixelRatio: 2,
      userAgent: "test",
      language: "en-US",
      timezone: "UTC",
      consoleErrors: [],
      ...metadataOverrides,
    },
  };
}

async function seedIssue(issue: Issue): Promise<void> {
  cachedIds.push(issue.id);
  vi.spyOn(api, "getIssue").mockResolvedValue(issue);
  vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
  prefetchIssue(issue.id);
  await Promise.resolve();
}

function renderStatic(issue: Issue): string {
  return renderToStaticMarkup(
    createElement(
      ModulesContext.Provider,
      { value: NO_MODULES },
      createElement(
        TooltipProvider,
        null,
        createElement(
          MemoryRouter,
          null,
          createElement(IssueDetailPane, { issueId: issue.id, projectId: issue.projectId }),
        ),
      ),
    ),
  );
}

async function mountPane(issue: Issue): Promise<HTMLElement> {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    root.render(
      createElement(
        ModulesContext.Provider,
        { value: NO_MODULES },
        createElement(
          TooltipProvider,
          null,
          createElement(
            MemoryRouter,
            null,
            createElement(IssueDetailPane, { issueId: issue.id, projectId: issue.projectId }),
          ),
        ),
      ),
    );
    await Promise.resolve();
  });
  return host;
}

describe("IssueDetailPane report header links", () => {
  it("renders an external anchor for valid http(s) web report URLs", async () => {
    const httpsIssue = makeIssue("iss-https", "https://example.com/checkout");
    await seedIssue(httpsIssue);

    const html = renderStatic(httpsIssue);
    expect(html).toContain('href="https://example.com/checkout"');

    const host = await mountPane(httpsIssue);
    const link = host.querySelector<HTMLAnchorElement>('header a[target="_blank"]');
    expect(link).not.toBeNull();
    expect(link?.getAttribute("href")).toBe("https://example.com/checkout");
    expect(link?.textContent).toContain("example.com/checkout");

    const httpIssue = makeIssue("iss-http", "http://example.com/cart");
    await seedIssue(httpIssue);
    expect(renderStatic(httpIssue)).toContain('href="http://example.com/cart"');
  });

  it("renders non-HTTP(S) web report URLs as plain text without an anchor or React error", async () => {
    const unsafeUrls = [
      "javascript:void(0)",
      "data:text/html,<script>alert(1)</script>",
      "custom-proto:inert-marker",
    ];

    for (const [index, url] of unsafeUrls.entries()) {
      const issue = makeIssue(`iss-unsafe-${index}`, url);
      await seedIssue(issue);

      const html = renderStatic(issue);
      expect(html).not.toContain('target="_blank"');
      expect(html).not.toContain(`href="${url}"`);
      expect(html).not.toMatch(/href="(?:javascript|data|custom-proto):/i);

      const host = await mountPane(issue);
      const headerAnchors = [...host.querySelectorAll<HTMLAnchorElement>("header a")];
      expect(headerAnchors.map((a) => a.getAttribute("href"))).toEqual(["/projects/proj-1"]);
      expect(host.querySelector('header a[target="_blank"]')).toBeNull();
      expect(host.querySelector("header")?.textContent).toContain(
        url === "javascript:void(0)"
          ? "void(0)"
          : url === "custom-proto:inert-marker"
            ? "inert-marker"
            : "text/html,<script>alert(1)</script>",
      );
    }
  });

  it("keeps native app deep links as plain text and allows https app links", async () => {
    const deepLinkIssue = makeIssue("iss-app-deep", "acme://checkout", {
      platform: "ios",
      title: "CheckoutViewController",
      app: { id: "com.acme.app", name: "Acme", version: "2.3.0", build: "45" },
    });
    await seedIssue(deepLinkIssue);
    const deepHost = await mountPane(deepLinkIssue);
    expect(deepHost.querySelector('header a[target="_blank"]')).toBeNull();
    expect(deepHost.querySelector("header")?.textContent).toContain("CheckoutViewController");

    const webLinkAppIssue = makeIssue("iss-app-web", "https://acme.test/checkout", {
      platform: "ios",
      title: "CheckoutViewController",
      app: { id: "com.acme.app", name: "Acme", version: "2.3.0", build: "45" },
    });
    await seedIssue(webLinkAppIssue);
    const webHost = await mountPane(webLinkAppIssue);
    const link = webHost.querySelector<HTMLAnchorElement>('header a[target="_blank"]');
    expect(link?.getAttribute("href")).toBe("https://acme.test/checkout");
  });
});
