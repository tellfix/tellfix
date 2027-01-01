import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@tellfix/shared";

vi.mock("@hono/auth-js/react", () => ({
  authConfigManager: { setConfig: () => {} },
  useSession: () => ({
    status: "authenticated",
    data: { user: { id: "u1", name: "Ada", email: "ada@example.com" } },
  }),
  signIn: vi.fn(async () => undefined),
  signOut: vi.fn(async () => undefined),
}));

import { clearBootCache, setCachedProjects } from "../lib/boot-cache";
import { ALL_MODULES, ModulesContext } from "../lib/modules";
import { ConsentShell } from "./ConsentPage";
import { Eyebrow } from "./Eyebrow";
import { ReporterCard } from "./IssueReporter";
import { IssueSentry } from "./IssueSentry";
import { IssueTrail } from "./IssueTrail";
import { ProjectLayout } from "./ProjectLayout";
import { SkipLink } from "./SkipLink";
import { TooltipProvider } from "./ui/tooltip";
import { Login } from "../pages/Login";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
const TEST_MODULES = new Set(ALL_MODULES);

const PROJECT: Project = {
  id: "p1",
  name: "Acme Web",
  key: "pk_p1",
  allowedOrigins: [],
  allowedApps: [],
  aiKey: false,
  emailCapture: "off",
  nameCapture: false,
  replyToEmail: null,
  sendReceiptEmail: false,
  sendResolutionEmail: false,
  showFixedNotice: false,
  resolutionMessage: null,
  teamAlertEmails: [],
  portalEnabled: false,
  portalSlug: null,
  portalShowDeclined: false,
  portalAllowSubmissions: false,
  portalAllowComments: false,
  issueCount: 2,
  featureRequestCount: 1,
  team: { id: "t1", name: "Acme", role: "owner" },
  createdAt: "2026-07-01T00:00:00.000Z",
};

function mount(node: ReactNode) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(node);
  });
  return host;
}

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  clearBootCache();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("accessibility shells and primitives", () => {
  it("renders SkipLink pointing at #main-content", () => {
    const host = mount(<SkipLink />);
    const link = host.querySelector("a");
    expect(link?.getAttribute("href")).toBe("#main-content");
    expect(link?.textContent).toBe("Skip to main content");
    expect(link?.className).toContain("sr-only");
    expect(link?.className).toContain("focus:not-sr-only");
  });

  it("moves focus without a hash navigation that would lose the triage queue", () => {
    const host = mount(
      <>
        <SkipLink />
        <main id="main-content" tabIndex={-1} />
      </>,
    );
    const before = { state: history.state, url: location.href };
    const state = { usr: { queue: { back: "/projects/p1", tab: "all" } } };
    try {
      history.replaceState(state, "", "#report");
      const activation = new MouseEvent("click", { bubbles: true, cancelable: true });
      host.querySelector("a")?.dispatchEvent(activation);
      expect(activation.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(host.querySelector("main"));
      expect(location.hash).toBe("#report");
      expect(history.state).toEqual(state);
    } finally {
      history.replaceState(before.state, "", before.url);
    }
  });

  it("renders Eyebrow with explicit span, h2, and h3 elements", () => {
    const host = mount(
      <div>
        <Eyebrow as="span">Label</Eyebrow>
        <Eyebrow as="h2">Section</Eyebrow>
        <Eyebrow as="h3">Subsection</Eyebrow>
      </div>,
    );
    const span = host.querySelector("span");
    const h2 = host.querySelector("h2");
    const h3 = host.querySelector("h3");
    expect(span?.textContent).toBe("Label");
    expect(h2?.textContent).toBe("Section");
    expect(h3?.textContent).toBe("Subsection");
    expect(h2?.tagName).toBe("H2");
    expect(h3?.tagName).toBe("H3");
    expect(host.querySelectorAll("h2, h3").length).toBe(2);
  });

  it("renders ReporterCard, IssueSentry, and legacy IssueTrail section labels as h2 headings", () => {
    const metadata = {
      url: "https://app.example.com/checkout",
      title: "Checkout",
      viewport: { width: 1280, height: 720 },
      devicePixelRatio: 2,
      userAgent: "Chrome",
      language: "en-US",
      timezone: "UTC",
      consoleErrors: ["TypeError: cannot read property 'id' of undefined"],
      sentry: { eventId: "evt_123" },
    };
    const host = mount(
      <div>
        <ReporterCard identity={{ name: "Ada Lovelace", email: "ada@example.com" }} fields={[]} />
        <IssueSentry issue={{ metadata }} />
        <IssueTrail metadata={metadata} />
      </div>,
    );
    expect([...host.querySelectorAll("h2")].map((el) => el.textContent?.trim())).toEqual([
      "Reported by",
      "Sentry",
      "Console errors · 1",
    ]);
  });

  it("renders SkipLink first, labeled navs, and focusable main in ProjectLayout", () => {
    setCachedProjects([PROJECT]);
    const host = mount(
      <ModulesContext value={TEST_MODULES}>
        <TooltipProvider>
          <MemoryRouter initialEntries={["/projects/p1"]}>
            <Routes>
              <Route path="/projects/:projectId" element={<ProjectLayout />}>
                <Route index element={<h1>Reports</h1>} />
              </Route>
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </ModulesContext>,
    );

    const focusables = [...host.querySelectorAll<HTMLElement>("a[href], button:not([disabled])")];
    expect(focusables[0]?.getAttribute("href")).toBe("#main-content");
    expect(focusables[0]?.textContent).toBe("Skip to main content");

    const navs = [...host.querySelectorAll("nav")];
    expect(navs.length).toBe(2);
    expect(navs.map((n) => n.getAttribute("aria-label"))).toEqual(["Project navigation", "Mobile project navigation"]);

    const mains = host.querySelectorAll("main");
    expect(mains).toHaveLength(1);
    expect(mains[0]?.id).toBe("main-content");
    expect(mains[0]?.getAttribute("tabindex")).toBe("-1");
  });

  it("renders a main landmark in ProjectLayout not-found state", () => {
    setCachedProjects([PROJECT]);
    const host = mount(
      <ModulesContext value={TEST_MODULES}>
        <TooltipProvider>
          <MemoryRouter initialEntries={["/projects/missing"]}>
            <Routes>
              <Route path="/projects/:projectId" element={<ProjectLayout />} />
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </ModulesContext>,
    );

    const mains = host.querySelectorAll("main#main-content");
    expect(mains).toHaveLength(1);
    expect(mains[0]?.getAttribute("tabindex")).toBe("-1");
  });

  it("renders SkipLink and main landmark in ConsentShell and main landmark in Login", () => {
    const consentHost = mount(
      <MemoryRouter>
        <ConsentShell>
          <h1>Authorize</h1>
        </ConsentShell>
      </MemoryRouter>,
    );
    expect(consentHost.querySelector('a[href="#main-content"]')?.textContent).toBe("Skip to main content");
    expect(consentHost.querySelectorAll("main#main-content")).toHaveLength(1);

    const loginHost = mount(
      <MemoryRouter initialEntries={["/login"]}>
        <Login />
      </MemoryRouter>,
    );
    expect(loginHost.querySelectorAll("main#main-content")).toHaveLength(1);
  });
});
