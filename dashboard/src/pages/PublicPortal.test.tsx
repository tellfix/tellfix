import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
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
  notifies: true,
  whiteLabel: false,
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

function LocationProbe({ onChange }: { onChange: (search: string) => void }) {
  const { search } = useLocation();
  onChange(search);
  return null;
}

function mountPortal(slug = "acme-web", search = "") {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  let currentSearch = search;
  act(() => {
    root.render(
      <MemoryRouter initialEntries={[`/p/${slug}/features${search}`]}>
        <LocationProbe
          onChange={(next) => {
            currentSearch = next;
          }}
        />
        <Routes>
          <Route path="/p/:slug/features" element={<PublicPortal />} />
        </Routes>
      </MemoryRouter>,
    );
  });
  return Object.assign(host, { getSearch: () => currentSearch });
}

function setInputValue(input: HTMLInputElement | null, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input?.dispatchEvent(new Event("input", { bubbles: true }));
    input?.dispatchEvent(new Event("change", { bubbles: true }));
  });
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
      expect.objectContaining({ email: "guest@example.com", action: "vote" }),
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

  it("puts the project's name in place of Tellfix's on a white-label plan, on the page and the tab", async () => {
    const load = vi.spyOn(api, "getPublicPortal").mockResolvedValue({ ...SAMPLE_PORTAL, whiteLabel: true });
    const host = mountPortal();
    // not even while the plan is still unknown
    expect(host.innerHTML + document.title).not.toMatch(/tellfix/i);
    await flush();
    expect(host.innerHTML + document.title).not.toMatch(/tellfix/i);
    expect(host.querySelector("main span")?.textContent).toBe("Acme Web");
    expect(document.title).toBe("Acme Web · Roadmap");

    load.mockRejectedValue(new ApiError("no", 500, {}));
    const failed = mountPortal();
    await flush();
    expect(failed.querySelector('[role="alert"]')).not.toBeNull();
    expect(failed.innerHTML).not.toMatch(/tellfix/i);
  });

  it("keeps Tellfix's logo and name on the other plans", async () => {
    vi.spyOn(api, "getPublicPortal").mockResolvedValue(SAMPLE_PORTAL);
    const host = mountPortal();
    await flush();
    expect(host.querySelector('img[src="/assets/tellfix-logo.png"]')).not.toBeNull();
    expect(host.querySelector("main span")?.textContent).toBe("tellfix");
    expect(document.title).toBe("Acme Web · Roadmap · Tellfix");
  });

  it("renders unavailable state on 404 without redirecting", async () => {
    vi.spyOn(api, "getPublicPortal").mockRejectedValue(new ApiError("Not found", 404, { error: "Not found" }));

    const host = mountPortal("missing-portal");
    await flush();

    expect(host.textContent).toContain("Portal unavailable");
  });

  it("shows line breaks in a description, and keeps search engines out", async () => {
    const [first] = SAMPLE_PORTAL.features;
    vi.spyOn(api, "getPublicPortal").mockResolvedValue({
      ...SAMPLE_PORTAL,
      features: [{ ...first!, description: "Night theme\n- follows the system" }],
    });
    const host = mountPortal();
    await flush();
    const description = [...host.querySelectorAll("p")].find((p) => p.textContent?.startsWith("Night theme"));
    expect(description?.className).toContain("whitespace-pre-wrap");
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe("noindex, nofollow");
  });

  it("neither asks for an email nor sends a remembered one when voters aren't emailed", async () => {
    localStorage.setItem("tellfix:portal-email", "guest@example.com");
    vi.spyOn(api, "getPublicPortal").mockResolvedValue({ ...SAMPLE_PORTAL, notifies: false });
    const vote = vi.spyOn(api, "votePublicFeature").mockRejectedValue(new ApiError("no", 500, {}));
    const host = mountPortal();
    await flush();
    expect(host.querySelector("#portal-voter-email")).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Upvote Dark mode"]')?.click());
    expect(vote.mock.calls[0]?.[2]).not.toHaveProperty("email");
  });

  it("gives each visitor an id of their own when storage is blocked, the same one while the page is open", async () => {
    const blocked = () => {
      throw new DOMException("blocked", "SecurityError");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
    const load = vi.spyOn(api, "getPublicPortal").mockResolvedValue(SAMPLE_PORTAL);
    const vote = vi.spyOn(api, "votePublicFeature").mockRejectedValue(new ApiError("no", 500, {}));
    const host = mountPortal();
    mountPortal();
    await flush();
    const [first, second] = load.mock.calls.map((call) => call[1]);
    expect(first).toMatch(/^.{8,}$/);
    expect(second).not.toBe(first);
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Upvote Dark mode"]')?.click());
    expect(vote.mock.calls[0]?.[2].voterId).toBe(first);
  });

  it("tells a capped network to come back tomorrow, not in a moment", async () => {
    vi.spyOn(api, "getPublicPortal").mockResolvedValue(SAMPLE_PORTAL);
    vi.spyOn(api, "votePublicFeature").mockRejectedValue(
      new ApiError("Try again tomorrow.", 429, { error: "Try again tomorrow.", code: "vote_cap" }),
    );
    const host = mountPortal();
    await flush();
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Upvote Dark mode"]')?.click());
    await flush();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Try again tomorrow.");
  });

  it("renders LoadError with a Try again button on 429 and 500 load failures and retries without leaking Tellfix", async () => {
    const load = vi
      .spyOn(api, "getPublicPortal")
      .mockRejectedValueOnce(new ApiError("Too many requests", 429, {}))
      .mockResolvedValueOnce(SAMPLE_PORTAL);

    const host = mountPortal();
    await flush();

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Too many requests");
    expect(host.innerHTML).not.toMatch(/tellfix/i);

    const retryBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Try again");
    expect(retryBtn).toBeTruthy();
    await act(async () => {
      retryBtn?.click();
    });
    await flush();

    expect(load).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("Acme Web");
    expect(host.textContent).toContain("Dark mode");
  });

  it("removes an existing vote with action unvote even when the email input contains invalid text", async () => {
    vi.spyOn(api, "getPublicPortal").mockResolvedValue(SAMPLE_PORTAL);
    const voteSpy = vi.spyOn(api, "votePublicFeature").mockResolvedValue({
      featureId: "f2",
      voted: false,
      requestCount: 1,
      voteCount: 0,
      demandCount: 1,
    });

    const host = mountPortal();
    await flush();

    setInputValue(host.querySelector<HTMLInputElement>("#portal-voter-email"), "not-an-email");

    const removeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Remove vote for CSV export"]');
    expect(removeBtn).toBeTruthy();
    await act(async () => {
      removeBtn?.click();
    });
    await flush();

    expect(voteSpy).toHaveBeenCalledTimes(1);
    expect(voteSpy).toHaveBeenCalledWith("acme-web", "f2", expect.objectContaining({ action: "unvote" }));
    expect(voteSpy.mock.calls[0]?.[2]).not.toHaveProperty("email");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Upvote CSV export"]')).toBeTruthy();
  });

  it("saves a valid email, attaches it to all upvoted features with action vote, shows neutral confirmation, and clears", async () => {
    vi.spyOn(api, "getPublicPortal").mockResolvedValue({
      ...SAMPLE_PORTAL,
      features: SAMPLE_PORTAL.features.map((f) => (f.id === "f1" ? { ...f, voted: true } : f)),
    });
    const voteSpy = vi.spyOn(api, "votePublicFeature").mockImplementation(async (_slug, featureId) => ({
      featureId,
      voted: true,
      requestCount: 1,
      voteCount: 2,
      demandCount: 3,
    }));

    const host = mountPortal();
    await flush();

    setInputValue(host.querySelector<HTMLInputElement>("#portal-voter-email"), "Alex@Acme.io");
    const saveBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save");
    expect(saveBtn).toBeTruthy();
    await act(async () => {
      saveBtn?.click();
    });
    await flush();

    expect(voteSpy).toHaveBeenCalledTimes(2);
    expect(voteSpy).toHaveBeenNthCalledWith(
      1,
      "acme-web",
      "f1",
      expect.objectContaining({ email: "alex@acme.io", action: "vote" }),
    );
    expect(voteSpy).toHaveBeenNthCalledWith(
      2,
      "acme-web",
      "f2",
      expect.objectContaining({ email: "alex@acme.io", action: "vote" }),
    );
    expect(localStorage.getItem("tellfix:portal-email")).toBe("alex@acme.io");

    const status = host.querySelector('[role="status"]');
    expect(status?.textContent).toContain("Notifications enabled for alex@acme.io");
    expect(status?.textContent).toContain("Applied to your 2 upvoted features");

    const clearBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Clear");
    expect(clearBtn).toBeTruthy();
    await act(async () => {
      clearBtn?.click();
    });
    expect(localStorage.getItem("tellfix:portal-email")).toBeNull();
    expect(host.querySelector<HTMLInputElement>("#portal-voter-email")?.value).toBe("");
    expect(host.querySelector('[role="status"]')).toBeNull();
  });

  it("syncs view, status filter, and sort order with URL search params and restores them on reload", async () => {
    vi.spyOn(api, "getPublicPortal").mockResolvedValue(SAMPLE_PORTAL);

    const host = mountPortal();
    await flush();
    expect(host.getSearch()).toBe("");

    // Change filter to Shipped and sort to Recently updated
    const shippedFilter = [...host.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Shipped"));
    const recentSort = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Recently updated");
    await act(async () => {
      shippedFilter?.click();
    });
    await act(async () => {
      recentSort?.click();
    });
    expect(host.getSearch()).toBe("?status=shipped&sort=recent");

    // Switch to Roadmap view
    const roadmapTab = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Roadmap");
    await act(async () => {
      roadmapTab?.click();
    });
    expect(host.getSearch()).toBe("?status=shipped&sort=recent&view=roadmap");

    // Mount fresh instance with saved URL params (simulating reload / shared link)
    const reloaded = mountPortal("acme-web", "?view=roadmap&status=shipped&sort=recent");
    await flush();
    const roadmapHeading = [...reloaded.querySelectorAll("h2")].map((h) => h.textContent?.trim());
    expect(roadmapHeading).toEqual(["Under review", "Planned", "In progress", "Shipped"]);

    // Switching back to defaults omits params for a clean URL
    const votingTab = [...reloaded.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Voting");
    await act(async () => {
      votingTab?.click();
    });
    expect(reloaded.getSearch()).toBe("?status=shipped&sort=recent");
    const openFilter = [...reloaded.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Open"));
    const demandSort = [...reloaded.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Most requested");
    await act(async () => {
      openFilter?.click();
    });
    await act(async () => {
      demandSort?.click();
    });
    expect(reloaded.getSearch()).toBe("");
  });

  it("toggles inline Show more and Show less expansion on RoadmapCard for long descriptions", async () => {
    const longDescription =
      "Allow enterprise workspaces to authenticate via Okta, Azure AD, and Google Workspace using standard SAML 2.0 metadata. Includes just-in-time user provisioning and role mapping.";
    vi.spyOn(api, "getPublicPortal").mockResolvedValue({
      ...SAMPLE_PORTAL,
      features: [{ ...SAMPLE_PORTAL.features[0]!, description: longDescription }, SAMPLE_PORTAL.features[1]!],
    });

    const host = mountPortal("acme-web", "?view=roadmap");
    await flush();

    const toggleBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Show more");
    expect(toggleBtn).toBeTruthy();
    expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");
    expect(toggleBtn?.className).toContain("focus-ring");

    const descParagraph = [...host.querySelectorAll("p")].find((p) => p.textContent === longDescription);
    expect(descParagraph?.className).toContain("line-clamp-3");
    expect(descParagraph?.getAttribute("title")).toBe(longDescription);

    await act(async () => {
      toggleBtn?.click();
    });

    expect(toggleBtn?.textContent?.trim()).toBe("Show less");
    expect(toggleBtn?.getAttribute("aria-expanded")).toBe("true");
    expect(descParagraph?.className).not.toContain("line-clamp-3");
    expect(descParagraph?.getAttribute("title")).toBeNull();

    // Short descriptions do not show a toggle button
    const showMoreButtons = [...host.querySelectorAll("button")].filter(
      (b) => b.textContent?.trim() === "Show more" || b.textContent?.trim() === "Show less",
    );
    expect(showMoreButtons).toHaveLength(1);
  });
});
