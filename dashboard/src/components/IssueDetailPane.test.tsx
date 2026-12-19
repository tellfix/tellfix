import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { Issue } from "@tellfix/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "../lib/api";
import { ALL_MODULES, ModulesContext } from "../lib/modules";
import { TooltipProvider } from "./ui/tooltip";
import { IssueDetailPane } from "./IssueDetailPane";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TEST_MODULES = new Set(ALL_MODULES);
const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function makeIssue(text: string): Issue {
  return {
    id: "iss_note_1",
    projectId: "proj_1",
    createdAt: "2026-07-01T12:00:00.000Z",
    status: "new",
    priority: "none",
    kind: "bug",
    text,
    metadata: {
      url: "https://app.example.com/checkout",
      title: "Checkout",
      viewport: { width: 390, height: 844 },
      devicePixelRatio: 2,
      userAgent: "Mozilla/5.0",
      language: "en-US",
      timezone: "UTC",
      consoleErrors: [],
    },
  };
}

async function mountDetail(text: string) {
  const issue = makeIssue(text);
  vi.spyOn(api, "getIssue").mockResolvedValue(issue);
  vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);

  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);

  await act(async () => {
    root.render(
      <ModulesContext.Provider value={TEST_MODULES}>
        <TooltipProvider>
          <MemoryRouter initialEntries={["/projects/proj_1/issues/iss_note_1"]}>
            <Routes>
              <Route
                path="/projects/:projectId/issues/:issueId"
                element={<IssueDetailPane issueId="iss_note_1" projectId="proj_1" />}
              />
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </ModulesContext.Provider>,
    );
  });

  await act(async () => {
    await Promise.resolve();
  });

  return host;
}

describe("IssueDetailPane note display", () => {
  it("renders a 100-character single-line note in full in the header without line-clamp-2 or Note figure", async () => {
    const note = "Checkout button stops responding after applying a coupon code on Safari 17 mobile during payment now";
    expect(note.length).toBe(100);

    const host = await mountDetail(note);
    const heading = host.querySelector("h2");
    expect(heading?.textContent).toBe(note);
    expect(heading?.className).not.toContain("line-clamp-2");

    const figures = [...host.querySelectorAll("figure")];
    expect(figures.some((f) => f.textContent?.includes("Note"))).toBe(false);
  });

  it("renders a multi-line note in full inside the Note figure and clamps the heading", async () => {
    const note = "Line one: tapped Pay Now.\nLine two: spinner never stopped.";
    expect(note.length).toBeLessThan(140);

    const host = await mountDetail(note);
    const heading = host.querySelector("h2");
    expect(heading?.className).toContain("line-clamp-2");

    const noteFigure = [...host.querySelectorAll("figure")].find((f) => f.textContent?.includes("Note"));
    expect(noteFigure).toBeDefined();
    const noteParagraph = noteFigure?.querySelector("p");
    expect(noteParagraph?.textContent).toBe(note);
    expect(noteParagraph?.className).toContain("whitespace-pre-wrap");
  });

  it("renders a 160-character note in full inside the Note figure and clamps the heading", async () => {
    const note = "A".repeat(160);

    const host = await mountDetail(note);
    const heading = host.querySelector("h2");
    expect(heading?.className).toContain("line-clamp-2");

    const noteFigure = [...host.querySelectorAll("figure")].find((f) => f.textContent?.includes("Note"));
    expect(noteFigure).toBeDefined();
    expect(noteFigure?.querySelector("p")?.textContent).toBe(note);
  });
});
