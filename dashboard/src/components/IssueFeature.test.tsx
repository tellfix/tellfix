import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Feature, Issue } from "@tellfix/shared";

import { api } from "../lib/api";
import { IssueFeature } from "./IssueFeature";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function makeFeatureIssue(): Issue {
  return {
    id: "iss_feat",
    projectId: "p1",
    createdAt: "2026-07-01T00:00:00.000Z",
    status: "open",
    priority: "medium",
    kind: "feature",
    text: "Add dark mode toggle",
    metadata: {
      url: "https://app.example.com/settings",
      title: "Settings",
      viewport: { width: 1280, height: 720 },
      devicePixelRatio: 2,
      userAgent: "test",
      language: "en-US",
      timezone: "UTC",
      consoleErrors: [],
    },
  };
}

function makeFeature(id: string, title: string, requestCount: number): Feature {
  return {
    id,
    projectId: "p1",
    title,
    status: "planned",
    isPublic: false,
    requestCount,
    voteCount: 0,
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
  };
}

describe("IssueFeature", () => {
  it("shows Loading features... while pending instead of Waiting to be sorted", async () => {
    const gate = deferred<Feature[]>();
    vi.spyOn(api, "listFeatures").mockReturnValue(gate.promise);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(
        <MemoryRouter>
          <IssueFeature issue={makeFeatureIssue()} projectId="p1" onChange={vi.fn()} />
        </MemoryRouter>,
      );
    });

    expect(host.textContent).toContain("Loading features...");
    expect(host.textContent).not.toContain("Waiting to be sorted");

    await act(async () => {
      gate.resolve([makeFeature("f1", "Dark mode", 4)]);
    });
    await flush();

    expect(host.textContent).not.toContain("Loading features...");
    expect(host.querySelector('[aria-label="Feature"]')).not.toBeNull();
  });

  it("shows StatusBanner with Retry when listFeatures fails and recovers on click", async () => {
    const listFeatures = vi
      .spyOn(api, "listFeatures")
      .mockRejectedValueOnce(new Error("Features service down"))
      .mockResolvedValueOnce([makeFeature("f1", "Dark mode", 4)]);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(
        <MemoryRouter>
          <IssueFeature issue={makeFeatureIssue()} projectId="p1" onChange={vi.fn()} />
        </MemoryRouter>,
      );
    });
    await flush();

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Features service down");

    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Retry");
    expect(retry).toBeDefined();
    await act(async () => {
      retry?.click();
    });
    await flush();

    expect(listFeatures).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('[aria-label="Feature"]')).not.toBeNull();
  });

  it("keeps feature load errors separate from createFeature mutation errors", async () => {
    vi.spyOn(api, "listFeatures").mockRejectedValueOnce(new Error("Load failed"));
    vi.spyOn(api, "createFeature").mockRejectedValueOnce(new Error("Create failed"));

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(
        <MemoryRouter>
          <IssueFeature issue={makeFeatureIssue()} projectId="p1" onChange={vi.fn()} />
        </MemoryRouter>,
      );
    });
    await flush();

    const createBtn = [...host.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "New feature from this",
    );
    await act(async () => {
      createBtn?.click();
    });
    await flush();

    const alerts = [...host.querySelectorAll('[role="alert"]')].map((el) => el.textContent);
    expect(alerts.some((t) => t?.includes("Load failed"))).toBe(true);
    expect(alerts.some((t) => t?.includes("Create failed"))).toBe(true);
  });
});
