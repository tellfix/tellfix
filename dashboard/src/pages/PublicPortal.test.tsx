import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicPortal as PublicPortalData } from "@tellfix/shared";

import { ApiError, api } from "../lib/api";
import { PublicPortal } from "./PublicPortal";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

const SAMPLE_PORTAL: PublicPortalData = {
  projectName: "Acme Web",
  slug: "acme-web",
  showDeclined: false,
  features: [
    {
      id: "f1",
      title: "Dark mode",
      description: "System-aware dark theme",
      status: "planned",
      requestCount: 3,
      voteCount: 5,
      demandCount: 8,
      voted: false,
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-07-02T00:00:00.000Z",
    },
    {
      id: "f2",
      title: "CSV export",
      description: "Export reports as CSV",
      status: "in_progress",
      requestCount: 1,
      voteCount: 1,
      demandCount: 2,
      voted: true,
      createdAt: "2026-06-05T00:00:00.000Z",
      updatedAt: "2026-07-10T00:00:00.000Z",
    },
    {
      id: "f3",
      title: "Slack alerts",
      description: "Notify Slack on new bugs",
      status: "shipped",
      requestCount: 4,
      voteCount: 6,
      demandCount: 10,
      voted: false,
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-07-05T00:00:00.000Z",
    },
  ],
};

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function mountPortal(slug = "acme-web") {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(
      <MemoryRouter initialEntries={[`/p/${slug}/features`]}>
        <Routes>
          <Route path="/p/:slug/features" element={<PublicPortal />} />
        </Routes>
      </MemoryRouter>,
    );
  });
  return host;
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("PublicPortal", () => {
  it("renders voting list sorted by demand, filters by status, switches to roadmap view, and submits upvotes with optional email", async () => {
    vi.spyOn(api, "getPublicPortal").mockResolvedValue(SAMPLE_PORTAL);
    const voteSpy = vi.spyOn(api, "votePublicFeature").mockResolvedValue({
      featureId: "f1",
      voted: true,
      requestCount: 3,
      voteCount: 6,
      demandCount: 9,
    });

    const host = mountPortal();
    await flush();

    // Default filter is Open (excludes shipped), sorted by demand (Dark mode 8 before CSV export 2)
    expect(host.textContent).toContain("Acme Web");
    const headings = [...host.querySelectorAll("h3")].map((h) => h.textContent);
    expect(headings).toEqual(["Dark mode", "CSV export"]);

    // Enter optional email and upvote Dark mode
    const emailInput = host.querySelector<HTMLInputElement>("#portal-voter-email");
    expect(emailInput).toBeTruthy();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      setter?.call(emailInput, "guest@example.com");
      emailInput?.dispatchEvent(new Event("input", { bubbles: true }));
      emailInput?.dispatchEvent(new Event("change", { bubbles: true }));
    });

    const upvoteBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Upvote Dark mode"]');
    expect(upvoteBtn).toBeTruthy();
    await act(async () => {
      upvoteBtn?.click();
    });
    await flush();

    expect(voteSpy).toHaveBeenCalledWith(
      "acme-web",
      "f1",
      expect.objectContaining({ email: "guest@example.com", action: "toggle" }),
    );
    const updatedBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Remove vote for Dark mode"]');
    expect(updatedBtn?.getAttribute("aria-pressed")).toBe("true");
    expect(updatedBtn?.textContent).toContain("9");

    // Switch to Roadmap view and verify stages
    const roadmapTab = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Roadmap");
    expect(roadmapTab).toBeTruthy();
    await act(async () => {
      roadmapTab?.click();
    });
    const stageHeadings = [...host.querySelectorAll("h2")].map((h) => h.textContent?.trim());
    expect(stageHeadings).toEqual(["Under review", "Planned", "In progress", "Shipped"]);
    expect(host.textContent).toContain("Slack alerts");
  });

  it("renders unavailable state on 404 without redirecting", async () => {
    vi.spyOn(api, "getPublicPortal").mockRejectedValue(new ApiError("Not found", 404, { error: "Not found" }));

    const host = mountPortal("missing-portal");
    await flush();

    expect(host.textContent).toContain("Portal unavailable");
  });
});
