import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Link, MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicPortal as PublicPortalData } from "@tellfix/shared";

import { ApiError, api } from "../lib/api";
import * as utils from "../lib/utils";
import { PublicPortal } from "./PublicPortal";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

const SAMPLE_PORTAL: PublicPortalData = {
  projectName: "Acme Web",
  slug: "acme-web",
  showDeclined: false,
  allowSubmissions: false,
  allowComments: false,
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
      commentCount: 0,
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
      commentCount: 0,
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
      commentCount: 0,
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

function setEmailInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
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

/** jsdom has no matchMedia; the portal asks it whether there is room beside the list. */
let screenWide = true;
window.matchMedia = () =>
  ({
    matches: screenWide,
    addEventListener: () => {},
    removeEventListener: () => {},
  }) as unknown as MediaQueryList;

describe("PublicPortal", () => {
  beforeEach(() => {
    screenWide = true;
  });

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

    const upvoteBtn = host.querySelector<HTMLButtonElement>('button[aria-label="8 votes, upvote Dark mode"]');
    expect(upvoteBtn).toBeTruthy();
    expect(upvoteBtn?.textContent?.trim()).toBe("8");
    expect(upvoteBtn?.getAttribute("aria-label")?.startsWith(upvoteBtn.textContent?.trim() ?? "")).toBe(true);
    await act(async () => {
      upvoteBtn?.click();
    });
    await flush();

    expect(voteSpy).toHaveBeenCalledWith(
      "acme-web",
      "f1",
      expect.objectContaining({ email: "guest@example.com", action: "toggle" }),
    );
    const updatedBtn = host.querySelector<HTMLButtonElement>('button[aria-label="9 votes, remove vote for Dark mode"]');
    expect(updatedBtn?.getAttribute("aria-pressed")).toBe("true");
    expect(updatedBtn?.textContent?.trim()).toBe("9");
    expect(updatedBtn?.getAttribute("aria-label")?.startsWith(updatedBtn.textContent?.trim() ?? "")).toBe(true);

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
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="8 votes, upvote Dark mode"]')?.click(),
    );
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
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="8 votes, upvote Dark mode"]')?.click(),
    );
    expect(vote.mock.calls[0]?.[2].voterId).toBe(first);
  });

  it("tells a capped network to come back tomorrow, not in a moment", async () => {
    vi.spyOn(api, "getPublicPortal").mockResolvedValue(SAMPLE_PORTAL);
    vi.spyOn(api, "votePublicFeature").mockRejectedValue(
      new ApiError("Try again tomorrow.", 429, { error: "Try again tomorrow.", code: "vote_cap" }),
    );
    const host = mountPortal();
    await flush();
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="8 votes, upvote Dark mode"]')?.click(),
    );
    await flush();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Try again tomorrow.");
  });

  it("prefixes upvote button aria-labels with singular and plural visible counts", async () => {
    const [base] = SAMPLE_PORTAL.features;
    if (!base) throw new Error("missing sample feature");
    vi.spyOn(api, "getPublicPortal").mockResolvedValue({
      ...SAMPLE_PORTAL,
      features: [
        { ...base, id: "f-zero", title: "Zero count", demandCount: 0, voted: false },
        { ...base, id: "f-one-unvoted", title: "One unvoted", demandCount: 1, voted: false },
        { ...base, id: "f-one-voted", title: "One voted", demandCount: 1, voted: true },
      ],
    });
    const host = mountPortal();
    await flush();

    const expected = [
      { label: "0 votes, upvote Zero count", count: "0", pressed: "false" },
      { label: "1 vote, upvote One unvoted", count: "1", pressed: "false" },
      { label: "1 vote, remove vote for One voted", count: "1", pressed: "true" },
    ];
    for (const { label, count, pressed } of expected) {
      const btn = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
      expect(btn).toBeTruthy();
      expect(btn?.getAttribute("aria-pressed")).toBe(pressed);
      expect(btn?.textContent?.trim()).toBe(count);
      expect(btn?.getAttribute("aria-label")?.startsWith(btn.textContent?.trim() ?? "")).toBe(true);
    }
  });

  it("keeps the default portal upvote-only when submissions and comments are disabled", async () => {
    vi.spyOn(api, "getPublicPortal").mockResolvedValue(SAMPLE_PORTAL);
    const host = mountPortal();
    await flush();
    expect(host.textContent).not.toContain("Suggest an idea");
    expect(host.textContent).not.toContain("0 comments");
  });

  it("opens the Suggest an idea modal, pre-fills email, submits, and shows review confirmation", async () => {
    vi.spyOn(api, "getPublicPortal").mockResolvedValue({ ...SAMPLE_PORTAL, allowSubmissions: true });
    const submitSpy = vi.spyOn(api, "submitPortalIdea").mockResolvedValue({ submitted: true });

    const host = mountPortal();
    await flush();

    // Fill notification email first
    const notifyInput = host.querySelector<HTMLInputElement>("#portal-voter-email");
    const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      inputSetter?.call(notifyInput, "maya@example.com");
      notifyInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const openBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Suggest an idea");
    expect(openBtn).toBeTruthy();
    act(() => openBtn?.click());

    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    expect(host.querySelector<HTMLInputElement>("#portal-idea-email")?.value).toBe("maya@example.com");

    const titleInput = host.querySelector<HTMLInputElement>("#portal-idea-title");
    const descInput = host.querySelector<HTMLTextAreaElement>("#portal-idea-description");
    const textareaSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    act(() => {
      inputSetter?.call(titleInput, "Linear status sync");
      titleInput?.dispatchEvent(new Event("input", { bubbles: true }));
      textareaSetter?.call(descInput, "Keep portal statuses synced automatically.");
      descInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const submitBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Submit idea");
    await act(async () => submitBtn?.click());
    await flush();

    expect(submitSpy).toHaveBeenCalledWith("acme-web", {
      title: "Linear status sync",
      description: "Keep portal statuses synced automatically.",
      guestName: null,
      guestEmail: "maya@example.com",
    });
    expect(dialog?.textContent).toContain("review it before publishing");
  });

  it("opens the Feature Detail Drawer with threaded comments and posts a new guest comment", async () => {
    const portalWithComments: PublicPortalData = {
      ...SAMPLE_PORTAL,
      allowComments: true,
      features: SAMPLE_PORTAL.features.map((f, idx) => ({ ...f, commentCount: idx === 0 ? 2 : 0 })),
    };
    vi.spyOn(api, "getPublicPortal").mockResolvedValue(portalWithComments);
    const listSpy = vi.spyOn(api, "listPublicFeatureComments").mockResolvedValue([
      {
        id: "c1",
        body: "Would save us hours every week.",
        authorName: "Maya K.",
        authorKind: "guest",
        createdAt: "2026-07-02T00:00:00.000Z",
        updatedAt: "2026-07-02T00:00:00.000Z",
      },
      {
        id: "c2",
        parentCommentId: "c1",
        body: "Aiming to roll this out in Q2.",
        authorName: "Alex",
        authorKind: "team",
        createdAt: "2026-07-03T00:00:00.000Z",
        updatedAt: "2026-07-03T00:00:00.000Z",
      },
    ]);
    const createSpy = vi.spyOn(api, "createPublicFeatureComment").mockResolvedValue({
      id: "c3",
      body: "Count me in!",
      authorName: "Sam R.",
      authorKind: "guest",
      createdAt: "2026-07-04T00:00:00.000Z",
      updatedAt: "2026-07-04T00:00:00.000Z",
    });

    const host = mountPortal();
    await flush();

    expect(host.textContent).toContain("2 comments");
    const commentTrigger = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("2 comments"));
    act(() => commentTrigger?.click());
    await flush();

    expect(listSpy).toHaveBeenCalledWith("acme-web", "f1");
    expect(host.textContent).toContain("Maya K.");
    expect(host.textContent).toContain("Would save us hours every week.");
    expect(host.textContent).toContain("Alex");
    expect(host.textContent).toContain("Team");
    expect(host.textContent).toContain("Aiming to roll this out in Q2.");

    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="Your name"]');
    const bodyInput = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]');
    const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    const textareaSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    act(() => {
      inputSetter?.call(nameInput, "Sam R.");
      nameInput?.dispatchEvent(new Event("input", { bubbles: true }));
      textareaSetter?.call(bodyInput, "Count me in!");
      bodyInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const postBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Post comment");
    await act(async () => postBtn?.click());
    await flush();

    expect(createSpy).toHaveBeenCalledWith("acme-web", "f1", {
      guestName: "Sam R.",
      body: "Count me in!",
      parentCommentId: null,
    });
    expect(host.textContent).toContain("Count me in!");
    expect(host.textContent).toContain("3 comments");
  });

  it("shows comments beside the list when wide, and in a modal that keeps the keyboard when not or on the roadmap", async () => {
    vi.spyOn(api, "getPublicPortal").mockResolvedValue({ ...SAMPLE_PORTAL, allowComments: true });
    vi.spyOn(api, "listPublicFeatureComments").mockResolvedValue([]);
    const button = (host: HTMLElement, text: string) =>
      [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
    const press = (key: string, shiftKey = false) =>
      act(() => {
        document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true }));
      });
    const openFirst = async (host: HTMLElement) => {
      const trigger = button(host, "0 comments");
      trigger.focus();
      act(() => trigger.click());
      await flush();
      return trigger;
    };

    const desktop = mountPortal();
    await flush();
    await openFirst(desktop);
    expect(desktop.querySelector('[role="region"]')).not.toBeNull();
    expect(desktop.querySelector('[role="dialog"]')).toBeNull();
    press("Escape");
    expect(desktop.querySelector('[role="region"]')).toBeNull();

    const checkModal = async (host: HTMLElement) => {
      const trigger = await openFirst(host);
      const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
      expect(dialog.getAttribute("aria-modal")).toBe("true");
      const close = dialog.querySelector<HTMLElement>('[aria-label="Close feature details"]')!;
      expect(document.activeElement).toBe(close);
      press("Tab", true);
      expect(document.activeElement).not.toBe(close);
      expect(dialog.contains(document.activeElement)).toBe(true);
      press("Tab");
      expect(document.activeElement).toBe(close);
      press("Escape");
      expect(host.querySelector('[role="dialog"]')).toBeNull();
      expect(document.activeElement).toBe(trigger);
    };

    act(() => button(desktop, "Roadmap").click());
    await checkModal(desktop);

    screenWide = false;
    const phone = mountPortal();
    await flush();
    await checkModal(phone);
  });

  it("isolates email typing from feature rows, debounces storage writes, flushes on immediate vote, and only re-renders the voted row", async () => {
    vi.spyOn(api, "getPublicPortal").mockResolvedValue(SAMPLE_PORTAL);
    const voteSpy = vi.spyOn(api, "votePublicFeature").mockResolvedValue({
      featureId: "f1",
      voted: true,
      requestCount: 3,
      voteCount: 6,
      demandCount: 9,
    });
    const timeAgoSpy = vi.spyOn(utils, "timeAgo");
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    const host = mountPortal();
    await flush();

    const emailInput = host.querySelector<HTMLInputElement>("#portal-voter-email");
    expect(emailInput).toBeTruthy();
    if (!emailInput) return;

    timeAgoSpy.mockClear();
    setItemSpy.mockClear();

    const typed = "Guest@Example.com";
    for (let i = 1; i <= typed.length; i++) {
      setEmailInputValue(emailInput, typed.slice(0, i));
    }

    // Typing should not trigger synchronous storage writes or re-render VotingRow items.
    expect(setItemSpy).not.toHaveBeenCalled();
    expect(timeAgoSpy).not.toHaveBeenCalled();

    // Immediate vote before debounce fires must send the latest trimmed lowercase email and flush storage.
    const upvoteBtn = host.querySelector<HTMLButtonElement>('button[aria-label="8 votes, upvote Dark mode"]');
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
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(setItemSpy).toHaveBeenCalledWith("tellfix:portal-email", typed);

    // Only the voted feature ("f1", updatedAt 2026-07-02) should re-render; unaffected "f2" (2026-07-10) must not.
    const renderedTimestamps = timeAgoSpy.mock.calls.map(([iso]) => iso);
    expect(renderedTimestamps.length).toBeGreaterThan(0);
    expect(renderedTimestamps.every((iso) => iso === "2026-07-02T00:00:00.000Z")).toBe(true);
  });

  it("flushes debounced email writes on blur, clears storage when emptied, and clears active vote errors on input", async () => {
    vi.spyOn(api, "getPublicPortal").mockResolvedValue(SAMPLE_PORTAL);
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    const removeItemSpy = vi.spyOn(Storage.prototype, "removeItem");

    const host = mountPortal();
    await flush();

    const emailInput = host.querySelector<HTMLInputElement>("#portal-voter-email");
    expect(emailInput).toBeTruthy();
    if (!emailInput) return;

    setItemSpy.mockClear();
    removeItemSpy.mockClear();

    // Invalid email triggers voteError; editing the input clears it.
    setEmailInputValue(emailInput, "not-an-email");
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="8 votes, upvote Dark mode"]')?.click();
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Enter a valid email address");

    setEmailInputValue(emailInput, "valid@example.com");
    expect(host.querySelector('[role="alert"]')).toBeNull();

    setItemSpy.mockClear();
    act(() => {
      emailInput.focus();
      emailInput.blur();
    });
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(setItemSpy).toHaveBeenCalledWith("tellfix:portal-email", "valid@example.com");

    // Clearing the email and blurring removes the stored key.
    setEmailInputValue(emailInput, "");
    expect(removeItemSpy).not.toHaveBeenCalled();
    act(() => {
      emailInput.focus();
      emailInput.blur();
    });
    expect(removeItemSpy).toHaveBeenCalledTimes(1);
    expect(removeItemSpy).toHaveBeenCalledWith("tellfix:portal-email");
  });

  it("flushes a pending debounced email write on unmount and cancels the timer", async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(api, "getPublicPortal").mockResolvedValue(SAMPLE_PORTAL);
      const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

      const host = mountPortal();
      await flush();

      const emailInput = host.querySelector<HTMLInputElement>("#portal-voter-email");
      expect(emailInput).toBeTruthy();
      if (!emailInput) return;

      setItemSpy.mockClear();
      setEmailInputValue(emailInput, "unmount@example.com");
      expect(setItemSpy).not.toHaveBeenCalled();

      act(() => {
        for (const r of roots.splice(0)) r.unmount();
      });

      expect(setItemSpy).toHaveBeenCalledTimes(1);
      expect(setItemSpy).toHaveBeenCalledWith("tellfix:portal-email", "unmount@example.com");

      // Advancing timers after unmount must not trigger a second write.
      vi.advanceTimersByTime(500);
      expect(setItemSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("writes a pending email when the page is reloaded or closed before the debounce fires", async () => {
    vi.spyOn(api, "getPublicPortal").mockResolvedValue(SAMPLE_PORTAL);
    const host = mountPortal();
    await flush();

    const emailInput = host.querySelector<HTMLInputElement>("#portal-voter-email");
    expect(emailInput).toBeTruthy();
    if (!emailInput) return;

    setEmailInputValue(emailInput, "reload@example.com");
    expect(localStorage.getItem("tellfix:portal-email")).toBeNull();
    window.dispatchEvent(new Event("pagehide"));
    expect(localStorage.getItem("tellfix:portal-email")).toBe("reload@example.com");
  });

  it("still shows the typed email, the one votes send, after moving to another portal", async () => {
    vi.spyOn(api, "getPublicPortal").mockResolvedValue(SAMPLE_PORTAL);
    const voteSpy = vi.spyOn(api, "votePublicFeature").mockResolvedValue({
      featureId: "f1",
      voted: true,
      requestCount: 3,
      voteCount: 6,
      demandCount: 9,
    });
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(
        <MemoryRouter initialEntries={["/p/acme-web/features"]}>
          <Link to="/p/other-web/features">Other portal</Link>
          <Routes>
            <Route path="/p/:slug/features" element={<PublicPortal />} />
          </Routes>
        </MemoryRouter>,
      );
    });
    await flush();

    const before = host.querySelector<HTMLInputElement>("#portal-voter-email");
    expect(before).toBeTruthy();
    if (!before) return;
    setEmailInputValue(before, "typed@example.com");

    act(() => host.querySelector("a")?.click());
    await flush();

    const after = host.querySelector<HTMLInputElement>("#portal-voter-email");
    expect(after).not.toBe(before);
    expect(after?.value).toBe("typed@example.com");
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="8 votes, upvote Dark mode"]')?.click();
    });
    expect(voteSpy).toHaveBeenCalledWith("other-web", "f1", expect.objectContaining({ email: "typed@example.com" }));
  });
});
