import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Outlet, Route, Routes, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CapturedMetadata, Issue, IssueComment, Project, TeamMember } from "@tellfix/shared";

import { toast } from "sonner";
import { api, ApiError } from "../lib/api";
import { cachedIssue, forgetIssue, prefetchIssue } from "../lib/issue-cache";
import { pageLabel } from "../lib/issue";
import { ALL_MODULES, EVERY_MODULE, ModulesContext } from "../lib/modules";
import type { ProjectOutletContext } from "../lib/useProject";
import { ConfirmProvider } from "./ConfirmProvider";
import { LiveAnnouncerProvider } from "./ui/live-announcer";
import { TooltipProvider } from "./ui/tooltip";
import { IssueDetailPane } from "./IssueDetailPane";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@hono/auth-js/react", () => ({
  authConfigManager: { setConfig: () => {} },
  useSession: () => ({
    data: { user: { id: "u1", name: "Alex Rivera", email: "alex@acme.io" } },
    status: "authenticated",
  }),
}));

type ReplayProps = {
  ref?: { current: { seek(ms: number): void } | null } | ((h: { seek(ms: number): void } | null) => void);
  onMeta?: (meta: { startTime: number; totalTime: number }) => void;
  onTimeChange?: (ms: number) => void;
  markers?: readonly { at: number; label?: string; tone?: string }[];
};
const replayControl = vi.hoisted(() => ({
  shouldThrow: false,
  props: null as ReplayProps | null,
  seek: vi.fn<(ms: number) => void>(),
}));
vi.mock("@tellfix/replay", () => ({
  SessionReplay: ({ ref, onMeta, onTimeChange, markers }: ReplayProps) => {
    if (replayControl.shouldThrow) throw new Error("Replay crashed");
    // a fresh object each render, so a test can tell whether the pane re-rendered
    replayControl.props = { onMeta, onTimeChange, markers };
    const handle = { seek: replayControl.seek };
    if (typeof ref === "function") ref(handle);
    else if (ref) ref.current = handle;
    return <div data-testid="replay-ok">Replay mounted</div>;
  },
}));

const TEST_MODULES = new Set(ALL_MODULES);
const ALL_TEST_MODULES = new Set(EVERY_MODULE);
const roots: Root[] = [];
const linkIds: string[] = [];

beforeEach(() => {
  vi.spyOn(api, "listMergedIssues").mockResolvedValue([]);
  vi.spyOn(api, "listDestinations").mockResolvedValue([]);
  vi.spyOn(api, "listMembers").mockResolvedValue([]);
});

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  replayControl.shouldThrow = false;
  replayControl.props = null;
  replayControl.seek.mockReset();
  forgetIssue("iss_cached");
  forgetIssue("iss_sync");
  forgetIssue("iss_poll");
  forgetIssue("iss_err");
  forgetIssue("iss_replay");
  for (const id of linkIds.splice(0)) forgetIssue(id);
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function makeIssue(id: string, overrides: Partial<Issue> = {}): Issue {
  return {
    id,
    projectId: "p1",
    createdAt: "2026-07-01T00:00:00.000Z",
    status: "new",
    priority: "medium",
    kind: "bug",
    text: "Checkout button unresponsive",
    metadata: {
      url: "https://app.example.com/checkout",
      title: "Checkout",
      viewport: { width: 1280, height: 720 },
      devicePixelRatio: 2,
      userAgent: "test",
      language: "en-US",
      timezone: "UTC",
      consoleErrors: [],
    },
    ...overrides,
  };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

const PROJECT: Project = {
  id: "p1",
  name: "Acme App",
  key: "pk_p1",
  allowedOrigins: [],
  allowedApps: [],
  aiKey: false,
  emailCapture: "off",
  nameCapture: false,
  sendReceiptEmail: false,
  sendResolutionEmail: false,
  replyToEmail: null,
  showFixedNotice: false,
  resolutionMessage: null,
  teamAlertEmails: [],
  portalEnabled: false,
  portalSlug: null,
  portalShowDeclined: false,
  portalAllowSubmissions: false,
  portalAllowComments: false,
  team: { id: "t1", name: "Team", role: "owner" },
  createdAt: "2026-07-01T00:00:00.000Z",
};

const OUTLET: ProjectOutletContext = {
  project: PROJECT,
  projects: [PROJECT],
  setProject: () => {},
  removeProject: () => {},
  setTeamName: () => {},
};

function paneTree(issueId: string) {
  return (
    <ModulesContext value={TEST_MODULES}>
      <ConfirmProvider>
        <TooltipProvider>
          <MemoryRouter initialEntries={[`/projects/p1/issues/${issueId}`]}>
            <Routes>
              <Route element={<Outlet context={OUTLET} />}>
                <Route
                  path="/projects/:projectId/issues/:issueId"
                  element={<IssueDetailPane issueId={issueId} projectId="p1" />}
                />
              </Route>
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </ConfirmProvider>
    </ModulesContext>
  );
}

function renderPane(issueId: string) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(paneTree(issueId));
  });
  return host;
}

describe("IssueDetailPane", () => {
  it("renders LoadError with Try again when initial load fails and recovers on retry", async () => {
    const issue = makeIssue("iss_err");
    vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    const getIssue = vi
      .spyOn(api, "getIssue")
      .mockRejectedValueOnce(new Error("Report unavailable"))
      .mockResolvedValueOnce(issue);

    const host = renderPane("iss_err");
    await flush();

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Report unavailable");

    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Try again");
    await act(async () => {
      retry?.click();
    });
    await flush();

    expect(getIssue).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Checkout button unresponsive");
  });

  it("preserves cached report content with an inline retry notice when background refresh fails", async () => {
    const cached = makeIssue("iss_cached", { text: "Cached report title" });
    const refreshed = makeIssue("iss_cached", { text: "Fresh report title" });
    vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    const getIssue = vi
      .spyOn(api, "getIssue")
      .mockResolvedValueOnce(cached)
      .mockRejectedValueOnce(new Error("502 Bad Gateway"))
      .mockResolvedValueOnce(refreshed);

    // Seed the issue cache as prefetching from the inbox does.
    prefetchIssue("iss_cached");
    await flush();

    const host = renderPane("iss_cached");
    await flush();

    // Cached content stays visible alongside the inline refresh error.
    expect(host.textContent).toContain("Cached report title");
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("502 Bad Gateway");

    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Try again");
    await act(async () => {
      retry?.click();
    });
    await flush();

    expect(getIssue).toHaveBeenCalledTimes(3);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Fresh report title");
  });

  it("drops a cached report when the fresh read says it is gone", async () => {
    const cached = makeIssue("iss_cached", { text: "Cached report title" });
    vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    vi.spyOn(api, "getIssue")
      .mockResolvedValueOnce(cached)
      .mockRejectedValueOnce(new ApiError("Not found", 404, { error: "Not found" }));

    prefetchIssue("iss_cached");
    await flush();

    const host = renderPane("iss_cached");
    await flush();

    expect(host.textContent).not.toContain("Cached report title");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Not found");
    expect(host.textContent).not.toContain("Couldn't refresh report");
    expect(cachedIssue("iss_cached")).toBeUndefined();
  });

  it("retries background polling with backoff instead of stalling after a failed poll", async () => {
    vi.useFakeTimers();
    const pending = makeIssue("iss_poll", {
      audio: { key: "a1", url: "/audio.webm", mime: "audio/webm", transcriptStatus: "pending" },
    });
    const done = makeIssue("iss_poll", {
      audio: { key: "a1", url: "/audio.webm", mime: "audio/webm", transcriptStatus: "done", transcript: "Hello world" },
    });

    vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    const getIssue = vi
      .spyOn(api, "getIssue")
      .mockResolvedValueOnce(pending)
      .mockRejectedValueOnce(new Error("Transient poll error"))
      .mockResolvedValueOnce(done);

    const host = renderPane("iss_poll");
    await flush();
    expect(getIssue).toHaveBeenCalledTimes(1);

    // First poll at 3s fails.
    await act(async () => {
      vi.advanceTimersByTime(3_000);
    });
    await flush();
    expect(getIssue).toHaveBeenCalledTimes(2);

    // Backoff schedules next poll at 6s (not 3s).
    await act(async () => {
      vi.advanceTimersByTime(3_000);
    });
    await flush();
    expect(getIssue).toHaveBeenCalledTimes(2);

    await act(async () => {
      vi.advanceTimersByTime(3_000);
    });
    await flush();
    expect(getIssue).toHaveBeenCalledTimes(3);
    expect(host.textContent).toContain("Hello world");
  });

  it("isolates SessionReplay render crashes inside a local ErrorBoundary", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    replayControl.shouldThrow = true;
    const issue = makeIssue("iss_replay", {
      text: "Report stays usable",
      session: { key: "s1", url: "/session.json" },
    });

    vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    vi.spyOn(api, "getIssue").mockResolvedValue(issue);

    const host = renderPane("iss_replay");
    await flush();

    expect(host.textContent).toContain("Report stays usable");
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Replay crashed");

    replayControl.shouldThrow = false;
    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Try again");
    await act(async () => {
      retry?.click();
    });

    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('[data-testid="replay-ok"]')).not.toBeNull();
  });
});

describe("IssueDetailPane Notify reporter", () => {
  it("starts ticked again on the next report after it was unticked on one", async () => {
    // Resolve moves on to the next report in the same pane: unticking it for
    // one report must not silence the next reporter too.
    const identity = { email: "reporter@example.com" };
    vi.spyOn(api, "getIssue").mockImplementation(async (id: string) =>
      makeIssue(id, { status: "open", metadata: { ...makeIssue(id).metadata, identity } }),
    );
    vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    linkIds.push("iss_notify_a", "iss_notify_b");
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => root.render(paneTree("iss_notify_a")));
    await flush();
    const box = () =>
      [...host.querySelectorAll("label")]
        .find((l) => l.textContent?.includes("Notify reporter"))
        ?.querySelector<HTMLInputElement>("input[type=checkbox]");
    expect(box()?.checked).toBe(true);
    act(() => box()?.click());
    expect(box()?.checked).toBe(false);

    act(() => root.render(paneTree("iss_notify_b")));
    await flush();
    expect(box()?.checked).toBe(true);
  });
});

describe("IssueDetailPane replay and trail", () => {
  it("asks the player for no marker row when nothing failed", async () => {
    const issue = makeIssue("iss_calm", { session: { key: "s1", url: "/session.json" } });
    vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    vi.spyOn(api, "getIssue").mockResolvedValue(issue);
    renderPane("iss_calm");
    await flush();
    expect(replayControl.props?.onMeta).toBeDefined();
    expect(replayControl.props?.markers).toBeUndefined();
  });

  it("marks failed requests and console errors on the replay, and seeks it from a trail row", async () => {
    const T0 = 1_765_000_000_000;
    const issue = makeIssue("iss_sync", {
      session: { key: "s1", url: "/session.json" },
      metadata: {
        ...makeIssue("iss_sync").metadata,
        console: [
          { at: T0 + 2_000, level: "error", text: "TypeError: total is undefined" },
          { at: T0 + 2_500, level: "warn", text: "slow" },
        ],
        requests: [
          { at: T0 + 1_000, method: "GET", url: "https://app.example.com/api/cart", status: 200, ms: 40 },
          { at: T0 + 3_000, method: "POST", url: "https://app.example.com/api/pay", status: 500, ms: 90 },
          // before the recording started: clamped to its start
          { at: T0 - 5_000, method: "GET", url: "https://app.example.com/api/me", failed: "network" },
        ],
      },
    });
    vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    vi.spyOn(api, "getIssue").mockResolvedValue(issue);

    const host = renderPane("iss_sync");
    await flush();
    expect(replayControl.props?.markers).toEqual([]);

    act(() => replayControl.props?.onMeta?.({ startTime: T0, totalTime: 10_000 }));
    expect(replayControl.props?.markers).toEqual([
      { at: 3_000, label: "POST /api/pay (500)", tone: "error" },
      { at: 0, label: "GET /api/me (failed: network)", tone: "error" },
      { at: 2_000, label: "TypeError: total is undefined", tone: "error" },
    ]);

    // playback moves the trail's highlight, re-rendering only when it passes an entry
    act(() => replayControl.props?.onTimeChange?.(2_100));
    const current = () => host.querySelector('[data-active="true"]')?.textContent ?? "";
    expect(current()).toContain("TypeError: total is undefined");
    const renders = replayControl.props;
    act(() => replayControl.props?.onTimeChange?.(2_116));
    expect(replayControl.props).toBe(renders);
    act(() => replayControl.props?.onTimeChange?.(3_200));
    expect(current()).toContain("/api/pay");

    const cartRow = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("/api/cart"),
    );
    act(() => cartRow?.click());
    expect(replayControl.seek).toHaveBeenCalledWith(1_000);
  });
});

describe("IssueDetailPane note display", () => {
  async function mountNote(id: string, overrides: Partial<Issue>) {
    vi.spyOn(api, "getIssue").mockResolvedValue(makeIssue(id, overrides));
    vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    const host = renderPane(id);
    await flush();
    forgetIssue(id);
    return host;
  }
  const noteFigure = (host: HTMLElement) =>
    [...host.querySelectorAll("figure")].find((f) => f.textContent?.includes("Note"));

  it("renders a 100-character single-line note in full in the header without line-clamp-2 or Note figure", async () => {
    const note = "Checkout button stops responding after applying a coupon code on Safari 17 mobile during payment now";
    expect(note.length).toBe(100);

    const host = await mountNote("iss_note_short", { text: note });
    const heading = host.querySelector("h1");
    expect(heading?.textContent).toBe(note);
    expect(heading?.className).not.toContain("line-clamp-2");
    expect(noteFigure(host)).toBeUndefined();
  });

  it("renders a multi-line note in full inside the Note figure and clamps the heading", async () => {
    const note = "Line one: tapped Pay Now.\nLine two: spinner never stopped.";
    expect(note.length).toBeLessThan(140);

    const host = await mountNote("iss_note_lines", { text: note });
    expect(host.querySelector("h1")?.className).toContain("line-clamp-2");
    const paragraph = noteFigure(host)?.querySelector("p");
    expect(paragraph?.textContent).toBe(note);
    expect(paragraph?.className).toContain("whitespace-pre-wrap");
  });

  it("renders a 160-character note in full inside the Note figure and clamps the heading", async () => {
    const note = "A".repeat(160);

    const host = await mountNote("iss_note_long", { text: note });
    expect(host.querySelector("h1")?.className).toContain("line-clamp-2");
    expect(noteFigure(host)?.querySelector("p")?.textContent).toBe(note);
  });

  it("clamps a heading that falls back to the page when the report has no note", async () => {
    const host = await mountNote("iss_note_none", {
      text: undefined,
      metadata: { ...makeIssue("x").metadata, title: `Checkout ${"step ".repeat(60)}` },
    });
    const heading = host.querySelector("h1");
    expect(heading?.textContent).toContain("Checkout step");
    expect(heading?.className).toContain("line-clamp-2");
    expect(noteFigure(host)).toBeUndefined();
  });
});

const APP = {
  platform: "ios",
  title: "CheckoutViewController",
  app: { id: "com.acme.app", name: "Acme", version: "2.3.0", build: "45" },
} as const;

/** Mounts the pane on a report sent from `url`, with any other metadata. */
async function mountAt(id: string, url: string, metadata: Partial<CapturedMetadata> = {}) {
  linkIds.push(id);
  const base = makeIssue(id);
  vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
  vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
  vi.spyOn(api, "getIssue").mockResolvedValue({ ...base, metadata: { ...base.metadata, url, ...metadata } });
  const host = renderPane(id);
  await flush();
  return host;
}

describe("IssueDetailPane page link", () => {
  it("links an http or https page as an external link", async () => {
    for (const [id, url, href] of [
      ["iss_link_https", "https://app.example.com/settings?tab=team", "https://app.example.com/settings?tab=team"],
      ["iss_link_http", "http://app.example.com/billing", "http://app.example.com/billing"],
      ["iss_link_padded", "  https://app.example.com/settings  ", "https://app.example.com/settings"],
      ["iss_link_upper", "HTTPS://APP.EXAMPLE.COM/Case", "https://app.example.com/Case"],
    ] as const) {
      const host = await mountAt(id, url);
      const link = host.querySelector<HTMLAnchorElement>('header a[target="_blank"]');
      expect(link?.getAttribute("href")).toBe(href);
      expect(link?.getAttribute("rel")).toBe("noreferrer");
      expect(link?.textContent).toBe(pageLabel(url));
    }
  });

  it("shows any other address as plain text, in the header and the Environment panel", async () => {
    for (const [index, url] of [
      "custom-handler://example/test",
      "javascript:alert(1)",
      "  javascript:alert(1)  ",
      "data:text/html,<script>alert(1)</script>",
      "/api/auth/signout",
      "//example.com/path",
      "not a url",
    ].entries()) {
      const host = await mountAt(`iss_link_unsafe_${index}`, url);
      const header = host.querySelector("header");
      // Only the back link to the project is left in the header.
      expect([...(header?.querySelectorAll("a") ?? [])].map((a) => a.getAttribute("href"))).toEqual(["/projects/p1"]);
      const page = [...(header?.querySelectorAll("span") ?? [])].find((span) => span.textContent === pageLabel(url));
      expect(page).toBeDefined();
      const aside = host.querySelector("aside");
      expect(aside?.textContent).toContain(url);
      expect(aside?.querySelector("a")).toBeNull();
    }
  });

  it("names an app's screen, linking it only when the app gave a web address", async () => {
    const deep = await mountAt("iss_link_app_deep", "acme://checkout", APP);
    expect(deep.querySelector('header a[target="_blank"]')).toBeNull();
    expect(deep.querySelector("header")?.textContent).toContain("CheckoutViewController");

    const web = await mountAt("iss_link_app_web", "https://acme.test/checkout", APP);
    const link = web.querySelector<HTMLAnchorElement>('header a[target="_blank"]');
    expect(link?.getAttribute("href")).toBe("https://acme.test/checkout");
    expect(link?.textContent).toBe("CheckoutViewController");
  });
});

describe("IssueDetailPane permanent delete and triage gating", () => {
  function Back() {
    const navigate = useNavigate();
    return (
      <button type="button" onClick={() => void navigate(-1)}>
        Browser back
      </button>
    );
  }

  function renderWithRole(
    issueId: string,
    opts: { role?: "owner" | "admin" | "member"; modules?: typeof ALL_TEST_MODULES; state?: unknown } = {},
  ) {
    const project: Project = {
      ...PROJECT,
      team: { id: "t1", name: "Team", role: opts.role ?? "owner" },
    };
    const outlet: ProjectOutletContext = { ...OUTLET, project, projects: [project] };
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(
        <ModulesContext value={opts.modules ?? ALL_TEST_MODULES}>
          <TooltipProvider>
            <MemoryRouter
              initialEntries={["/previous", { pathname: `/projects/p1/issues/${issueId}`, state: opts.state ?? null }]}
            >
              <Back />
              <Routes>
                <Route path="/previous" element={<div>Previous page</div>} />
                <Route element={<Outlet context={outlet} />}>
                  <Route path="/projects/:projectId" element={<div data-testid="project-inbox">Inbox</div>} />
                  <Route
                    path="/projects/:projectId/issues/:issueId"
                    element={<IssueDetailPane issueId={issueId} projectId="p1" />}
                  />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ModulesContext>,
      );
    });
    return host;
  }

  it("lets team admins confirm permanent deletion and navigates back to the project inbox", async () => {
    const id = "iss_del_admin";
    linkIds.push(id);
    vi.spyOn(api, "getIssue").mockResolvedValue(makeIssue(id));
    vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    vi.spyOn(api, "listIssueComments").mockResolvedValue([]);
    const del = vi.spyOn(api, "deleteIssue").mockResolvedValue({ ok: true, deleted: 1 });

    const host = renderWithRole(id, { role: "admin" });
    await flush();

    const deleteTrigger = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Delete");
    expect(deleteTrigger).toBeDefined();

    // Open confirmation dialog and cancel first.
    await act(async () => {
      deleteTrigger?.click();
    });
    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Delete this report?");

    const cancelBtn = [...(dialog?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.trim() === "Cancel");
    await act(async () => {
      cancelBtn?.click();
    });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(del).not.toHaveBeenCalled();

    // Reopen and confirm permanent deletion.
    await act(async () => {
      deleteTrigger?.click();
    });
    const confirmBtn = [...(host.querySelector('[role="dialog"]')?.querySelectorAll("button") ?? [])].find(
      (b) => b.textContent?.trim() === "Delete permanently",
    );
    await act(async () => {
      confirmBtn?.click();
    });
    await flush();

    expect(del).toHaveBeenCalledWith(id);
    expect(host.querySelector('[data-testid="project-inbox"]')).not.toBeNull();
  });

  it("goes back to the filtered Features board a request was opened from", async () => {
    vi.spyOn(api, "getIssue").mockImplementation(async (id) => ({ ...makeIssue(id), kind: "feature" }));
    vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    vi.spyOn(api, "listIssueComments").mockResolvedValue([]);
    for (const [id, back, href] of [
      ["iss_req_a", "/projects/p1/features?status=shipped", "/projects/p1/features?status=shipped"],
      ["iss_req_b", "https://elsewhere.test/", "/projects/p1/features"],
    ] as const) {
      linkIds.push(id);
      const host = renderWithRole(id, { state: { back } });
      await flush();
      const link = [...host.querySelectorAll("a")].find((a) => a.textContent?.trim() === "Features");
      expect(link?.getAttribute("href")).toBe(href);
    }
  });

  it("invalidates the deleted report without navigating away after Back", async () => {
    const id = "iss_del_after_back";
    linkIds.push(id);
    vi.spyOn(api, "getIssue").mockResolvedValue(makeIssue(id));
    vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    vi.spyOn(api, "listMergedIssues").mockResolvedValue([]);
    vi.spyOn(api, "listIssueComments").mockResolvedValue([]);
    vi.spyOn(api, "listProjectTags").mockResolvedValue([]);
    vi.spyOn(api, "listMembers").mockResolvedValue([]);
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const del = vi.spyOn(api, "deleteIssue").mockImplementation(async () => {
      await pending;
      return { ok: true, deleted: 1 };
    });
    prefetchIssue(id);
    await flush();
    const host = renderWithRole(id);
    await flush();
    expect(cachedIssue(id)?.id).toBe(id);
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Delete report"]')?.click());
    const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
    act(() => button("Delete permanently")?.click());
    expect(del).toHaveBeenCalledWith(id);
    act(() => button("Browser back")?.click());
    await flush();
    expect(host.textContent).toContain("Previous page");
    finish();
    await flush();
    expect(cachedIssue(id)).toBeUndefined();
    expect(host.textContent).toContain("Previous page");
  });

  it("loads the discussion again when a comment is posted before it has loaded", async () => {
    const id = "iss_early_note";
    linkIds.push(id);
    vi.spyOn(api, "getIssue").mockResolvedValue(makeIssue(id));
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    vi.spyOn(api, "listMergedIssues").mockResolvedValue([]);
    vi.spyOn(api, "listProjectTags").mockResolvedValue([]);
    vi.spyOn(api, "listMembers").mockResolvedValue([]);
    vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
    const comment = (commentId: string, body: string): IssueComment => ({
      id: commentId,
      issueId: id,
      author: { id: "u1", name: "Alex Rivera" },
      visibility: "internal",
      body,
      mentionedUserIds: [],
      createdAt: "2026-07-01T02:00:00.000Z",
      updatedAt: "2026-07-01T02:00:00.000Z",
    });
    const older = comment("c1", "Seen on staging");
    const mine = comment("c2", "Fixing it now");
    const list = vi
      .spyOn(api, "listIssueComments")
      .mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValueOnce([older, mine]);
    vi.spyOn(api, "createIssueComment").mockResolvedValue(mine);
    const host = renderWithRole(id, { role: "member" });
    await flush();
    const panel = host.querySelector('section[aria-label="Discussion and activity"]')!;
    const note = panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="New comment"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(note, mine.body);
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => note.form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click());
    await flush();
    expect(list).toHaveBeenCalledTimes(2);
    expect(panel.textContent).toContain(older.body);
    expect(panel.textContent).toContain(mine.body);
  });

  it("loads the project's tags again when one is created before they have loaded", async () => {
    const id = "iss_early_tag";
    linkIds.push(id);
    vi.spyOn(api, "getIssue").mockResolvedValue(makeIssue(id));
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    vi.spyOn(api, "listMergedIssues").mockResolvedValue([]);
    vi.spyOn(api, "listIssueComments").mockResolvedValue([]);
    vi.spyOn(api, "listMembers").mockResolvedValue([]);
    vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
    const tag = (tagId: string, name: string) => ({
      id: tagId,
      projectId: "p1",
      name,
      slug: name.toLowerCase(),
      createdAt: "2026-07-01T00:00:00.000Z",
    });
    const list = vi
      .spyOn(api, "listProjectTags")
      .mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValueOnce([tag("t1", "Billing"), tag("t2", "Mobile")]);
    vi.spyOn(api, "createProjectTag").mockResolvedValue(tag("t2", "Mobile"));
    vi.spyOn(api, "triageIssue").mockResolvedValue(makeIssue(id, { tags: [tag("t2", "Mobile")] }));
    const host = renderWithRole(id, { role: "owner" });
    await flush();
    const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
    act(() => button("Add tags")?.click());
    const search = host.querySelector<HTMLInputElement>('input[aria-label="Search or create project tag"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, "Mobile");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button('Create "Mobile"')?.click());
    await flush();
    expect(list).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[aria-label="Manage issue tags"]')?.textContent).toContain("Billing");
  });

  it("posts the first internal comment inline and keeps Activity in chronological order", async () => {
    const id = "iss_internal_note";
    linkIds.push(id);
    vi.spyOn(api, "getIssue").mockResolvedValue(makeIssue(id));
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    vi.spyOn(api, "listMergedIssues").mockResolvedValue([]);
    vi.spyOn(api, "listIssueComments").mockResolvedValue([]);
    vi.spyOn(api, "listProjectTags").mockResolvedValue([]);
    vi.spyOn(api, "listMembers").mockResolvedValue([]);
    vi.spyOn(api, "getIssueActivity").mockResolvedValue([
      { id: "e2", issueId: id, kind: "priority", from: "medium", to: "high", createdAt: "2026-07-01T03:00:00.000Z" },
      { id: "e1", issueId: id, kind: "status", from: "new", to: "open", createdAt: "2026-07-01T01:00:00.000Z" },
    ]);
    const body = "Reproduced on staging";
    const post = vi.spyOn(api, "createIssueComment").mockResolvedValue({
      id: "c1",
      issueId: id,
      author: { id: "u1", name: "Alex Rivera" },
      visibility: "internal",
      body,
      mentionedUserIds: [],
      createdAt: "2026-07-01T02:00:00.000Z",
      updatedAt: "2026-07-01T02:00:00.000Z",
    });
    const host = renderWithRole(id, { role: "member" });
    await flush();
    const panel = host.querySelector('section[aria-label="Discussion and activity"]')!;
    const selected = () => panel.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
    expect(selected()).toBe("Activity 3");
    const note = panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="New comment"]')!;
    expect(note.form?.textContent).toContain("Internal only");
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(note, body);
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => note.form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click());
    await flush();
    expect(post).toHaveBeenCalledWith(id, { body, visibility: "internal", mentionedUserIds: undefined });
    expect(selected()).toBe("Activity 4");
    expect(note.value).toBe("");
    const items = [...panel.querySelectorAll('ol[aria-label="Report activity"] > li')].map((item) => item.textContent);
    expect(items).toHaveLength(4);
    expect(items[0]).toContain("Reported");
    expect(items[1]).toContain("changed status");
    expect(items[2]).toContain("Internal only · Alex Rivera");
    expect(items[2]).toContain(body);
    expect(items[3]).toContain("changed priority");
  });

  it("hides the Delete button for non-admin team members", async () => {
    const id = "iss_del_member";
    linkIds.push(id);
    vi.spyOn(api, "getIssue").mockResolvedValue(makeIssue(id));
    vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    vi.spyOn(api, "listIssueComments").mockResolvedValue([]);

    const host = renderWithRole(id, { role: "member" });
    await flush();

    const deleteTrigger = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Delete");
    expect(deleteTrigger).toBeUndefined();
    const discussionTab = [...host.querySelectorAll('[role="tab"]')].find((b) => b.textContent?.includes("Discussion"));
    expect(discussionTab).toBeDefined();
    await act(async () => {
      (discussionTab as HTMLButtonElement | undefined)?.click();
    });
    expect(host.textContent).toContain("Internal only");
  });

  it("hides assignee, comments, and delete controls when triage module is disabled", async () => {
    const id = "iss_no_triage";
    linkIds.push(id);
    vi.spyOn(api, "getIssue").mockResolvedValue(makeIssue(id));
    vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    vi.spyOn(api, "listIssueComments").mockResolvedValue([]);

    const noTriage = new Set([...EVERY_MODULE].filter((m) => m !== "triage"));
    const host = renderWithRole(id, { role: "owner", modules: noTriage });
    await flush();

    expect([...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Delete")).toBeUndefined();
    expect(
      [...host.querySelectorAll('[role="tab"]')].find((b) => b.textContent?.includes("Discussion")),
    ).toBeUndefined();
    expect(host.textContent).not.toContain("Internal only");
    expect(host.querySelector('[aria-keyshortcuts="U"]')).toBeNull();
  });

  it("supports switching to Public reply and labels public and guest comments in Discussion and Activity", async () => {
    const id = "iss_public_reply";
    linkIds.push(id);
    const issue = makeIssue(id);
    issue.metadata.identity = { email: "reporter@acme.test", name: "Pat" };
    vi.spyOn(api, "getIssue").mockResolvedValue(issue);
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    vi.spyOn(api, "listMergedIssues").mockResolvedValue([]);
    vi.spyOn(api, "listProjectTags").mockResolvedValue([]);
    vi.spyOn(api, "listMembers").mockResolvedValue([
      { userId: "u1", email: "alex.rivera@acme.test", name: "Alex Rivera", role: "member" } as TeamMember,
    ]);
    vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
    vi.spyOn(api, "listIssueComments").mockResolvedValue([
      {
        id: "c_guest",
        issueId: id,
        visibility: "public",
        guestName: "Pat Reporter",
        guestEmail: "reporter@acme.test",
        body: "Still broken after clearing cache",
        mentionedUserIds: [],
        createdAt: "2026-07-01T01:00:00.000Z",
        updatedAt: "2026-07-01T01:00:00.000Z",
      },
    ]);
    const audience = vi
      .spyOn(api, "getPublicReplyAudience")
      .mockResolvedValue({ reporterEmail: "reporter@acme.test", onShareLink: true });
    const post = vi.spyOn(api, "createIssueComment").mockResolvedValue({
      id: "c_pub",
      issueId: id,
      author: { id: "u1", name: "Alex Rivera" },
      visibility: "public",
      body: "We deployed a fix — can you try again?",
      mentionedUserIds: [],
      createdAt: "2026-07-01T02:00:00.000Z",
      updatedAt: "2026-07-01T02:00:00.000Z",
    });

    const host = renderWithRole(id, { role: "member" });
    await flush();
    const panel = host.querySelector('section[aria-label="Discussion and activity"]')!;

    // Existing guest comment is labeled Guest in Discussion tab.
    expect(panel.textContent).toContain("Pat Reporter");
    expect(panel.textContent).toContain("Guest");

    // Default visibility is Internal; switch to Public reply.
    const internalRadio = [...panel.querySelectorAll<HTMLButtonElement>('button[role="radio"]')].find(
      (b) => b.textContent?.trim() === "Internal",
    )!;
    const publicRadio = [...panel.querySelectorAll<HTMLButtonElement>('button[role="radio"]')].find(
      (b) => b.textContent?.trim() === "Public reply",
    )!;
    expect(internalRadio.getAttribute("aria-checked")).toBe("true");
    expect(publicRadio.getAttribute("aria-checked")).toBe("false");

    await act(async () => publicRadio.click());
    expect(publicRadio.getAttribute("aria-checked")).toBe("true");
    await flush();
    const textarea = panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="Public reply"]')!;
    const hintOf = (field: Element) => document.getElementById(field.getAttribute("aria-describedby")!)?.textContent;
    const typeIn = (field: HTMLTextAreaElement | HTMLInputElement, text: string) =>
      act(() => {
        const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
        Object.getOwnPropertyDescriptor(proto.prototype, "value")?.set?.call(field, text);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    expect(hintOf(textarea)).toBe("Public. Emails reporter@acme.test. Shown on the share link.");

    // The guest's thread is not the reporter's: it emails nobody, and still says so once text is typed.
    const threadReply = panel.querySelector<HTMLInputElement>('input[aria-label="Reply publicly to thread"]')!;
    typeIn(threadReply, "Thanks Pat");
    expect(hintOf(threadReply)).toBe("Public. Emails neither the guest nor the reporter. Shown on the share link.");
    expect(threadReply.form?.querySelector('button[type="submit"]')?.textContent).toBe("Send reply");

    // Asked again on focus: the link may have been turned off, the reporter unsubscribed.
    audience.mockResolvedValue({ reporterEmail: null, onShareLink: false });
    await act(async () => textarea.focus());
    await flush();
    expect(hintOf(textarea)).toBe("Public. Does not email the reporter. Not shown on a share link yet.");
    audience.mockRejectedValue(new Error("offline"));
    await act(async () => threadReply.focus());
    await flush();
    expect(hintOf(textarea)).toBe("Public. Could not check who it reaches.");

    // No @ list here: what it inserts is part of a teammate's email.
    typeIn(textarea, "cc @al");
    expect(panel.querySelector('ul[aria-label="Mention teammate"]')).toBeNull();
    const internal = [...panel.querySelectorAll<HTMLButtonElement>('button[role="radio"]')][0]!;
    await act(async () => internal.click());
    expect(panel.querySelector('ul[aria-label="Mention teammate"]')).not.toBeNull();
    await act(async () => publicRadio.click());

    typeIn(textarea, "We deployed a fix — can you try again?");
    await act(async () => textarea.form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click());
    await flush();

    expect(post).toHaveBeenCalledWith(id, {
      body: "We deployed a fix — can you try again?",
      visibility: "public",
      mentionedUserIds: undefined,
    });
    // Visibility resets back to Internal after posting.
    expect(internalRadio.getAttribute("aria-checked")).toBe("true");
    expect(panel.textContent).toContain("Public reply");

    // Switch to Activity tab and confirm labels for both Guest and Public reply.
    const activityTab = [...panel.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) =>
      b.textContent?.includes("Activity"),
    )!;
    await act(async () => activityTab.click());
    const items = [...panel.querySelectorAll('ol[aria-label="Report activity"] > li')].map((li) => li.textContent);
    expect(items.some((t) => t?.includes("Guest · Pat Reporter"))).toBe(true);
    expect(items.some((t) => t?.includes("Public reply · Alex Rivera"))).toBe(true);
  });
});

describe("IssueDetailPane Copy for AI", () => {
  it("copies an MCP get_issue handoff prompt and includes the share link while active", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const issue = makeIssue("iss_ai_handoff");
    linkIds.push(issue.id);
    vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    vi.spyOn(api, "getIssue").mockResolvedValue(issue);
    const getShare = vi.spyOn(api, "getIssueShare").mockResolvedValue({ share: null });
    vi.spyOn(api, "createIssueShare").mockResolvedValue({
      share: {
        id: "sh_ai",
        issueId: issue.id,
        includeReporter: false,
        allowGuestComments: false,
        createdAt: "2026-12-18T10:00:00Z",
        token: "tfs_ai_token",
        url: "https://app.tellfix.dev/share/tfs_ai_token",
      },
    });
    vi.spyOn(api, "revokeIssueShare").mockResolvedValue({ revoked: true });

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(
        <ModulesContext value={ALL_TEST_MODULES}>
          <ConfirmProvider>
            <LiveAnnouncerProvider>
              <TooltipProvider>
                <MemoryRouter initialEntries={[`/projects/p1/issues/${issue.id}`]}>
                  <Routes>
                    <Route element={<Outlet context={OUTLET} />}>
                      <Route
                        path="/projects/:projectId/issues/:issueId"
                        element={<IssueDetailPane issueId={issue.id} projectId="p1" />}
                      />
                    </Route>
                  </Routes>
                </MemoryRouter>
              </TooltipProvider>
            </LiveAnnouncerProvider>
          </ConfirmProvider>
        </ModulesContext>,
      );
    });
    await flush();

    const copyAiBtn = () =>
      Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Copy for AI"))!;

    const copyError = vi.spyOn(toast, "error").mockImplementation(() => "error");
    writeText.mockRejectedValueOnce(new Error("Denied"));
    await act(async () => copyAiBtn().click());
    expect(copyError).toHaveBeenCalledWith("Couldn't copy to the clipboard");
    expect(copyAiBtn()).toBeDefined();

    // Before sharing: copies prompt with issue ID and get_issue, no share link.
    const aiBtn = copyAiBtn();
    await act(async () => {
      aiBtn.focus();
      aiBtn.click();
    });
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining("iss_ai_handoff"));
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining("get_issue"));
    expect(writeText).toHaveBeenLastCalledWith(expect.not.stringContaining("Share link:"));
    expect(host.querySelector('[data-live-announcer="polite"]')?.textContent?.trim()).toBe(
      "Copied for AI to clipboard",
    );
    expect(document.activeElement).toBe(aiBtn);

    // Enable share link through the Share popover.
    const shareBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Share")!;
    await act(async () => {
      shareBtn.click();
    });
    const createBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Create link"),
    )!;
    await act(async () => {
      createBtn.click();
    });

    const liveShare = {
      id: "sh_ai",
      issueId: issue.id,
      includeReporter: false,
      allowGuestComments: false,
      createdAt: "2026-12-18T10:00:00Z",
    };
    getShare.mockResolvedValue({ share: liveShare });
    // While share link is active: Copy for AI includes it.
    await act(async () => {
      Array.from(host.querySelectorAll("button"))
        .find((b) => b.textContent?.includes("Copy for AI") || b.textContent?.includes("Copied"))!
        .click();
    });
    expect(writeText).toHaveBeenLastCalledWith(
      expect.stringContaining("Share link: https://app.tellfix.dev/share/tfs_ai_token"),
    );

    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining("/api/shared/tfs_ai_token?format=markdown"));
    getShare.mockResolvedValue({ share: { ...liveShare, id: "sh_replaced" } });
    await act(async () => {
      Array.from(host.querySelectorAll("button"))
        .find((b) => b.textContent?.includes("Copy for AI") || b.textContent?.includes("Copied"))!
        .click();
    });
    expect(writeText).toHaveBeenLastCalledWith(expect.not.stringContaining("tfs_ai_token"));

    // After revoking: Copy for AI omits the revoked share link.
    const revokeBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Revoke link"),
    )!;
    act(() => {
      revokeBtn.click();
    });
    const confirmRevokeBtn = Array.from(
      host.querySelectorAll<HTMLButtonElement>('[role="dialog"][aria-modal="true"] button'),
    ).find((b) => b.textContent === "Revoke link")!;
    await act(async () => {
      confirmRevokeBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      Array.from(host.querySelectorAll("button"))
        .find((b) => b.textContent?.includes("Copy for AI") || b.textContent?.includes("Copied"))!
        .click();
    });
    expect(writeText).toHaveBeenLastCalledWith(expect.not.stringContaining("tfs_ai_token"));
  });
});

describe("IssueDetailPane secondary resource recovery and stale response protection", () => {
  it("retries a failed secondary fetch without re-running unrelated secondary fetches", async () => {
    const issue = makeIssue("iss_sec");
    vi.spyOn(api, "getIssue").mockResolvedValue(issue);
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    const getActivity = vi
      .spyOn(api, "getIssueActivity")
      .mockRejectedValueOnce(new Error("Activity backend down"))
      .mockResolvedValueOnce([
        {
          id: "ev_1",
          issueId: "iss_sec",
          kind: "status",
          from: "new",
          to: "open",
          actor: { id: "u1", name: "Alex Rivera" },
          createdAt: "2026-07-01T00:05:00.000Z",
        },
      ]);
    const listComments = vi.spyOn(api, "listIssueComments").mockResolvedValue([]);
    const listTags = vi.spyOn(api, "listProjectTags").mockResolvedValue([]);
    const listMembers = vi.spyOn(api, "listMembers").mockResolvedValue([]);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(
        <ModulesContext value={ALL_TEST_MODULES}>
          <TooltipProvider>
            <MemoryRouter initialEntries={["/projects/p1/issues/iss_sec"]}>
              <Routes>
                <Route element={<Outlet context={OUTLET} />}>
                  <Route
                    path="/projects/:projectId/issues/:issueId"
                    element={<IssueDetailPane issueId="iss_sec" projectId="p1" />}
                  />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ModulesContext>,
      );
    });
    await flush();

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Activity backend down");
    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Retry");
    expect(retry).toBeDefined();

    await act(async () => {
      retry?.click();
    });
    await flush();

    expect(getActivity).toHaveBeenCalledTimes(2);
    expect(listComments).toHaveBeenCalledTimes(1);
    expect(listTags).toHaveBeenCalledTimes(1);
    expect(listMembers).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Alex Rivera");
  });

  it("discards stale comments from an earlier report when navigating rapidly between reports", async () => {
    const issueA = makeIssue("iss_a", { text: "Report A" });
    const issueB = makeIssue("iss_b", { text: "Report B" });
    let resolveCommentsA!: (list: Awaited<ReturnType<typeof api.listIssueComments>>) => void;
    const commentsAPromise = new Promise<Awaited<ReturnType<typeof api.listIssueComments>>>((res) => {
      resolveCommentsA = res;
    });

    vi.spyOn(api, "getIssue").mockImplementation(async (id) => (id === "iss_a" ? issueA : issueB));
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
    vi.spyOn(api, "listProjectTags").mockResolvedValue([]);
    vi.spyOn(api, "listIssueComments").mockImplementation((id) =>
      id === "iss_a"
        ? commentsAPromise
        : Promise.resolve([
            {
              id: "c_b",
              issueId: "iss_b",
              authorId: "u1",
              body: "Comment belonging to Report B",
              visibility: "internal",
              mentionedUserIds: [],
              createdAt: "2026-07-01T01:00:00.000Z",
              updatedAt: "2026-07-01T01:00:00.000Z",
              author: { id: "u1", name: "Alex Rivera", email: "alex@acme.io" },
            },
          ]),
    );

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    const renderFor = (id: string) => {
      act(() => {
        root.render(
          <ModulesContext value={ALL_TEST_MODULES}>
            <TooltipProvider>
              <MemoryRouter initialEntries={[`/projects/p1/issues/${id}`]}>
                <Routes>
                  <Route element={<Outlet context={OUTLET} />}>
                    <Route
                      path="/projects/:projectId/issues/:issueId"
                      element={<IssueDetailPane issueId={id} projectId="p1" />}
                    />
                  </Route>
                </Routes>
              </MemoryRouter>
            </TooltipProvider>
          </ModulesContext>,
        );
      });
    };

    renderFor("iss_a");
    await flush();
    expect(host.textContent).toContain("Report A");

    // Rapidly navigate to Report B while Report A's comments are still in flight.
    renderFor("iss_b");
    await flush();
    expect(host.textContent).toContain("Report B");
    expect(host.textContent).toContain("Comment belonging to Report B");

    // Late resolution of Report A's comments must not overwrite Report B.
    await act(async () => {
      resolveCommentsA([
        {
          id: "c_a",
          issueId: "iss_a",
          authorId: "u1",
          body: "Stale comment from Report A",
          visibility: "internal",
          mentionedUserIds: [],
          createdAt: "2026-07-01T01:00:00.000Z",
          updatedAt: "2026-07-01T01:00:00.000Z",
          author: { id: "u1", name: "Alex Rivera", email: "alex@acme.io" },
        },
      ]);
    });
    await flush();

    expect(host.textContent).toContain("Comment belonging to Report B");
    expect(host.textContent).not.toContain("Stale comment from Report A");
  });
});

describe("IssueDetailPane screenshot sizing", () => {
  it("holds the place of crop and full screenshots", async () => {
    const id = "iss_shot_sized";
    linkIds.push(id);
    const issue = makeIssue(id, {
      crop: { key: "crop", url: "https://cdn.example.com/crop.png" },
      region: { x: 40, y: 80, width: 320, height: 180 },
      screenshot: { key: "screenshot", url: "https://cdn.example.com/full.png" },
    });
    vi.spyOn(api, "getIssue").mockResolvedValue(issue);

    const host = renderPane(id);
    await flush();

    const cropBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Enlarge highlighted region"]');
    const cropImg = cropBtn?.querySelector<HTMLImageElement>("img");
    expect(cropBtn?.classList.contains("bg-elevated")).toBe(true);
    expect(cropImg?.getAttribute("width")).toBe("320");
    expect(cropImg?.getAttribute("height")).toBe("180");

    const fullBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Enlarge full screenshot"]');
    const fullImg = fullBtn?.querySelector<HTMLImageElement>("img");
    expect(fullBtn?.classList.contains("bg-elevated")).toBe(true);
    expect(fullImg?.getAttribute("width")).toBe("1280");
    expect(fullImg?.getAttribute("height")).toBe("720");
  });

  it("sizes a close-up as it is cut from the window, and lets go of a picture that fails", async () => {
    const id = "iss_shot_tall";
    linkIds.push(id);
    vi.spyOn(api, "getIssue").mockResolvedValue(
      makeIssue(id, {
        crop: { key: "crop", url: "https://cdn.example.com/crop.png" },
        // taller than the 1280x720 window, and starting above it
        region: { x: 100, y: -1900, width: 1240, height: 3000 },
      }),
    );
    const host = renderPane(id);
    await flush();
    const img = host.querySelector<HTMLImageElement>('button[aria-label="Enlarge highlighted region"] img')!;
    expect([img.getAttribute("width"), img.getAttribute("height")]).toEqual(["1180", "720"]);
    // the picture's own shape counts once it loads: nothing may pin the box
    expect(img.className).toContain("h-auto");
    expect(img.closest("button")?.getAttribute("style")).toBeNull();

    act(() => {
      img.dispatchEvent(new Event("error"));
    });
    expect(img.hasAttribute("width")).toBe(false);
    expect(img.hasAttribute("height")).toBe(false);
  });

  it("holds no place when region is missing or viewport is zero", async () => {
    const id = "iss_shot_unsized";
    linkIds.push(id);
    const base = makeIssue(id);
    const issue = makeIssue(id, {
      crop: { key: "crop", url: "https://cdn.example.com/crop.png" },
      screenshot: { key: "screenshot", url: "https://cdn.example.com/full.png" },
      metadata: { ...base.metadata, viewport: { width: 0, height: 0 } },
    });
    vi.spyOn(api, "getIssue").mockResolvedValue(issue);

    const host = renderPane(id);
    await flush();

    const cropBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Enlarge highlighted region"]');
    const cropImg = cropBtn?.querySelector<HTMLImageElement>("img");
    expect(cropBtn?.classList.contains("bg-elevated")).toBe(true);
    expect(cropImg?.getAttribute("width")).toBeNull();
    expect(cropImg?.getAttribute("height")).toBeNull();

    const fullBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Enlarge full screenshot"]');
    const fullImg = fullBtn?.querySelector<HTMLImageElement>("img");
    expect(fullBtn?.classList.contains("bg-elevated")).toBe(true);
    expect(fullImg?.getAttribute("width")).toBeNull();
    expect(fullImg?.getAttribute("height")).toBeNull();
  });
});

describe("IssueDetailPane screen recording sizing", () => {
  it("reserves guarded landscape and portrait dimensions and releases them on error", async () => {
    const landscapeId = "iss_video_landscape";
    linkIds.push(landscapeId);
    vi.spyOn(api, "getIssue").mockResolvedValue(
      makeIssue(landscapeId, {
        video: { key: "video.mp4", url: "https://cdn.example.com/landscape.mp4", mime: "video/mp4" },
      }),
    );

    const landscapeHost = renderPane(landscapeId);
    await flush();

    const landscapeVideo = landscapeHost.querySelector<HTMLVideoElement>("video");
    if (!landscapeVideo) throw new Error("Missing landscape recording");
    expect(landscapeVideo.getAttribute("width")).toBe("1280");
    expect(landscapeVideo.getAttribute("height")).toBe("720");
    expect(landscapeVideo.className).toBe("block h-auto w-full rounded-xl bg-elevated");

    act(() => {
      landscapeVideo.dispatchEvent(new Event("error"));
    });
    expect(landscapeVideo.hasAttribute("width")).toBe(false);
    expect(landscapeVideo.hasAttribute("height")).toBe(false);

    const portraitId = "iss_video_portrait";
    linkIds.push(portraitId);
    const base = makeIssue(portraitId);
    vi.spyOn(api, "getIssue").mockResolvedValue(
      makeIssue(portraitId, {
        video: { key: "portrait.mp4", url: "https://cdn.example.com/portrait.mp4", mime: "video/mp4" },
        metadata: { ...base.metadata, viewport: { width: 390, height: 844 } },
      }),
    );

    const portraitHost = renderPane(portraitId);
    await flush();

    const portraitVideo = portraitHost.querySelector<HTMLVideoElement>("video");
    if (!portraitVideo) throw new Error("Missing portrait recording");
    expect(portraitVideo.getAttribute("width")).toBe("390");
    expect(portraitVideo.getAttribute("height")).toBe("844");
    expect(portraitVideo.className).toBe("block h-auto w-full rounded-xl bg-elevated");
  });

  it("omits width and height on screen recordings when viewport is zero", async () => {
    const id = "iss_video_unsized";
    linkIds.push(id);
    const base = makeIssue(id);
    vi.spyOn(api, "getIssue").mockResolvedValue(
      makeIssue(id, {
        video: { key: "video.mp4", url: "https://cdn.example.com/video.mp4", mime: "video/mp4" },
        metadata: { ...base.metadata, viewport: { width: 0, height: 0 } },
      }),
    );

    const host = renderPane(id);
    await flush();

    const video = host.querySelector<HTMLVideoElement>("video");
    if (!video) throw new Error("Missing recording");
    expect(video.getAttribute("width")).toBeNull();
    expect(video.getAttribute("height")).toBeNull();
    expect(video.className).toBe("block h-auto w-full rounded-xl bg-elevated");
  });

  it("keeps the same video node mounted when appEvents transitions from loading to ready", async () => {
    const id = "iss_video_events_transition";
    linkIds.push(id);
    const base = makeIssue(id);
    let resolveEvents!: (res: Response) => void;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveEvents = resolve;
        }),
    );
    vi.spyOn(api, "getIssue").mockResolvedValue(
      makeIssue(id, {
        video: { key: "clip.mp4", url: "https://cdn.example.com/clip.mp4", mime: "video/mp4" },
        events: { key: "events.json", url: "https://cdn.example.com/events.json" },
        metadata: { ...base.metadata, viewport: { width: 390, height: 844 } },
      }),
    );

    const host = renderPane(id);
    await flush();

    expect(fetchSpy).toHaveBeenCalledWith("https://cdn.example.com/events.json", expect.any(Object));
    const videoBefore = host.querySelector<HTMLVideoElement>("video");
    if (!videoBefore) throw new Error("Missing recording");
    expect(videoBefore.getAttribute("width")).toBe("390");
    expect(videoBefore.getAttribute("height")).toBe("844");
    expect(host.textContent).not.toContain("taps marked");

    Object.defineProperty(videoBefore, "duration", { value: 30, configurable: true });
    videoBefore.currentTime = 18.2;

    await act(async () => {
      resolveEvents(
        new Response(
          JSON.stringify([
            { type: "screen", name: "Cart", at: 11900 },
            { type: "tap", x: 195, y: 422, at: 12000, id: "checkout" },
          ]),
        ),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    await flush();

    const videoAfter = host.querySelector<HTMLVideoElement>("video");
    expect(videoAfter).toBe(videoBefore);
    expect(videoAfter?.currentTime).toBe(18.2);
    expect(host.textContent).toContain("taps marked");
    expect(videoAfter?.parentElement?.textContent).toContain("Cart");
  });
});
