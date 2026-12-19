import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import type { Issue } from "@tellfix/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "../lib/api";
import { forgetIssue } from "../lib/issue-cache";
import { pageLabel } from "../lib/issue";
import { ModulesContext } from "../lib/modules";
import { TooltipProvider } from "./ui/tooltip";
import { IssueDetailPane } from "./IssueDetailPane";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EMPTY_MODULES = new Set<never>();
const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function makeIssue(id: string, url: string): Issue {
  return {
    id,
    projectId: "p1",
    createdAt: "2026-07-01T12:00:00.000Z",
    status: "new",
    priority: "medium",
    kind: "bug",
    text: "Testing page URL rendering",
    metadata: {
      url,
      title: "Marker",
      viewport: { width: 1280, height: 800 },
      devicePixelRatio: 1,
      userAgent: "test-agent",
      language: "en-US",
      timezone: "UTC",
      consoleErrors: [],
    },
  };
}

async function mountIssue(id: string, url: string): Promise<HTMLElement> {
  forgetIssue(id);
  const issue = makeIssue(id, url);
  vi.spyOn(api, "getIssue").mockResolvedValue(issue);
  vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
  vi.spyOn(api, "listMergedIssues").mockResolvedValue([]);

  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  roots.push(root);

  await act(async () => {
    root.render(
      <ModulesContext.Provider value={EMPTY_MODULES}>
        <TooltipProvider>
          <MemoryRouter initialEntries={[`/projects/p1/issues/${id}`]}>
            <IssueDetailPane issueId={id} projectId="p1" />
          </MemoryRouter>
        </TooltipProvider>
      </ModulesContext.Provider>,
    );
  });

  return container;
}

describe("IssueDetailPane page URL link", () => {
  it("renders http and https page URLs as external links", async () => {
    for (const [id, url, expectedHref] of [
      ["iss_https", "https://app.example.com/settings?tab=team", "https://app.example.com/settings?tab=team"],
      ["iss_http", "http://app.example.com/billing", "http://app.example.com/billing"],
      ["iss_padded", "  https://app.example.com/settings  ", "https://app.example.com/settings"],
    ] as const) {
      const container = await mountIssue(id, url);
      const header = container.querySelector("header");
      const link = header?.querySelector<HTMLAnchorElement>('a[target="_blank"]');

      expect(link).not.toBeNull();
      expect(link?.getAttribute("href")).toBe(expectedHref);
      expect(link?.getAttribute("rel")).toBe("noreferrer");
      expect(link?.textContent).toBe(pageLabel(url));
      expect(link?.querySelector("svg")).not.toBeNull();
    }
  });

  it("renders non-HTTP schemes, relative paths, protocol-relative URLs, and unparseable values as plain text", async () => {
    for (const [index, url] of [
      "custom-handler://example/test",
      "javascript:alert(1)",
      "  javascript:alert(1)  ",
      "/api/auth/signout",
      "//example.com/path",
      "not a url",
    ].entries()) {
      const container = await mountIssue(`iss_unsafe_${index}`, url);
      const header = container.querySelector("header");
      const anchors = [...container.querySelectorAll("a")];

      expect(anchors.find((a) => a.getAttribute("href") === url)).toBeUndefined();
      expect(header?.querySelector('a[target="_blank"]')).toBeNull();

      const metaSpans = [...(header?.querySelectorAll("div span") ?? [])];
      const pageSpan = metaSpans.find((span) => span.textContent === pageLabel(url));
      expect(pageSpan).toBeDefined();
      expect(pageSpan?.closest("a")).toBeNull();

      // Raw m.url remains visible as plain text in the Environment sidebar.
      const aside = container.querySelector("aside");
      expect(aside?.textContent).toContain(url);
      expect(aside?.querySelector("a")).toBeNull();
    }
  });
});
