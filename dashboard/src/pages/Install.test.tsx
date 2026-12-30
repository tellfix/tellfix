import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, MemoryRouter, RouterProvider, type InitialEntry } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@tellfix/shared";

const sessionState = vi.hoisted(() => ({
  status: "unauthenticated" as "loading" | "authenticated" | "unauthenticated",
  data: null as unknown,
}));

vi.mock("@hono/auth-js/react", () => ({
  authConfigManager: { setConfig: vi.fn() },
  useSession: () => sessionState,
  signIn: vi.fn(async () => undefined),
  signOut: vi.fn(async () => undefined),
}));

import { LiveAnnouncerProvider } from "../components/ui/live-announcer";
import { api } from "../lib/api";
import { cachedProjects, clearBootCache, setCachedProjects } from "../lib/boot-cache";
import { Install, InstallAndroid, InstallExpo, InstallFlutter, InstallIOS, InstallReactNative } from "./Install";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

const ACME_IOS: Project = {
  id: "p-ios",
  name: "Acme iOS",
  key: "pk_live_9f4a2c8e1b",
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
  issueCount: 0,
  featureRequestCount: 0,
  team: { id: "t1", name: "Acme", role: "owner" },
  createdAt: "2026-07-01T00:00:00.000Z",
};

const ROUTES = [
  { path: "/install", element: <Install /> },
  { path: "/install/ios", element: <InstallIOS /> },
  { path: "/install/android", element: <InstallAndroid /> },
  { path: "/install/react-native", element: <InstallReactNative /> },
  { path: "/install/expo", element: <InstallExpo /> },
  { path: "/install/flutter", element: <InstallFlutter /> },
  { path: "/projects/:projectId/settings", element: <div data-page="settings">Settings</div> },
  { path: "/projects/:projectId", element: <div data-page="reports">Reports</div> },
  { path: "/", element: <div data-page="home">Home</div> },
];

function mountInstall(initialEntry: InitialEntry) {
  const router = createMemoryRouter(ROUTES, { initialEntries: [initialEntry] });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(
      <LiveAnnouncerProvider>
        <RouterProvider router={router} />
      </LiveAnnouncerProvider>,
    );
  });
  return { host, router };
}

async function flush(ticks = 4) {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

beforeEach(() => {
  sessionState.status = "unauthenticated";
  sessionState.data = null;
});

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  clearBootCache();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("Install pages", () => {
  it.each([
    ["/install", "All guides", 0],
    ["/install/ios", "iOS", 1],
    ["/install/android", "Android", 1],
    ["/install/react-native", "React Native", 1],
    ["/install/expo", "Expo", 2],
    ["/install/flutter", "Flutter", 1],
  ] as const)(
    "renders InstallShell chrome, platform nav, and accessible CodePanes publicly on %s",
    (path, activeLabel, expectedPanes) => {
      const listProjects = vi.spyOn(api, "listProjects");
      const { host } = mountInstall(path);

      // SkipLink + main landmark
      const skip = host.querySelector<HTMLAnchorElement>('a[href="#main-content"]');
      expect(skip?.textContent).toBe("Skip to main content");
      const main = host.querySelector("main#main-content");
      expect(main?.getAttribute("tabindex")).toBe("-1");

      // Header chrome with Wordmark and Your projects return link
      expect(host.querySelector("header")?.textContent).toContain("tellfix");
      expect(host.querySelector('header nav a[href="/"]')?.textContent).toBe("Your projects");

      // Platform navigation row with active indicator
      const nav = host.querySelector('nav[aria-label="Install guide platforms"]');
      const navLinks = [...(nav?.querySelectorAll("a") ?? [])];
      expect(navLinks.map((a) => a.textContent)).toEqual([
        "All guides",
        "iOS",
        "Android",
        "React Native",
        "Expo",
        "Flutter",
      ]);
      const current = nav?.querySelector('a[aria-current="page"]');
      expect(current?.textContent).toBe(activeLabel);

      // Copyable code panes with fallback pk_YOUR_KEY
      const codeBlocks = [...host.querySelectorAll<HTMLElement>("pre")];
      expect(codeBlocks).toHaveLength(expectedPanes);
      const copyButtons = [...host.querySelectorAll<HTMLButtonElement>('button[aria-label="Copy snippet"]')];
      expect(copyButtons).toHaveLength(expectedPanes);
      if (expectedPanes > 0) {
        expect(host.textContent).toContain("pk_YOUR_KEY");
      }

      // Unauthenticated public visit must never call listProjects
      expect(listProjects).not.toHaveBeenCalled();
    },
  );

  it("injects live projectKey from router state, supports one-click return, and preserves context across platform switches", async () => {
    sessionState.status = "authenticated";
    sessionState.data = { user: { id: "u1", email: "ada@example.com" } };
    const listProjects = vi.spyOn(api, "listProjects");

    const { host, router } = mountInstall({
      pathname: "/install/ios",
      search: "?project=p-ios",
      state: {
        projectId: "p-ios",
        projectKey: "pk_live_9f4a2c8e1b",
        projectName: "Acme iOS",
        returnTo: "/projects/p-ios/settings?tab=install",
        returnLabel: "Back to Settings",
      },
    });

    expect(host.querySelector("header")?.textContent).toContain("Acme iOS");
    expect(host.querySelector('header a[href="/projects/p-ios/settings?tab=install"]')?.textContent).toBe(
      "Back to Settings",
    );
    expect(host.querySelector("pre")?.textContent).toContain("pk_live_9f4a2c8e1b");
    expect(host.querySelector("pre")?.textContent).not.toContain("pk_YOUR_KEY");
    expect(listProjects).not.toHaveBeenCalled();

    // Switch to Android via platform nav bar
    const androidLink = host.querySelector<HTMLAnchorElement>(
      'nav[aria-label="Install guide platforms"] a[href="/install/android?project=p-ios"]',
    );
    expect(androidLink).not.toBeNull();
    act(() => {
      androidLink?.dispatchEvent(new MouseEvent("click", { button: 0, bubbles: true, cancelable: true }));
    });
    await flush(2);

    expect(router.state.location.pathname).toBe("/install/android");
    expect(router.state.location.search).toBe("?project=p-ios");
    expect(host.querySelector("pre")?.textContent).toContain("pk_live_9f4a2c8e1b");
    expect(host.querySelector('header a[href="/projects/p-ios/settings?tab=install"]')?.textContent).toBe(
      "Back to Settings",
    );

    // Return to Settings in one click
    const backLink = host.querySelector<HTMLAnchorElement>('header a[href="/projects/p-ios/settings?tab=install"]');
    act(() => {
      backLink?.dispatchEvent(new MouseEvent("click", { button: 0, bubbles: true, cancelable: true }));
    });
    await flush(2);

    expect(router.state.location.pathname).toBe("/projects/p-ios/settings");
    expect(router.state.location.search).toBe("?tab=install");
    expect(host.querySelector('[data-page="settings"]')).not.toBeNull();
  });

  it("resolves live projectKey from cachedProjects or non-redirecting api.listProjects on reload with ?project", async () => {
    sessionState.status = "authenticated";
    sessionState.data = { user: { id: "u1", email: "ada@example.com" } };

    // Case 1: cachedProjects() already populated
    setCachedProjects([ACME_IOS]);
    const listProjects = vi.spyOn(api, "listProjects").mockResolvedValue([ACME_IOS]);
    const first = mountInstall("/install/flutter?project=p-ios");
    expect(first.host.querySelector("pre")?.textContent).toContain("pk_live_9f4a2c8e1b");
    expect(first.host.querySelector("header")?.textContent).toContain("Acme iOS");
    expect(listProjects).not.toHaveBeenCalled();

    // Case 2: cold reload with empty cache fetches with redirects: false
    clearBootCache();
    const second = mountInstall("/install/ios?project=p-ios");
    await flush();
    expect(listProjects).toHaveBeenCalledWith({ redirects: false });
    expect(second.host.querySelector("pre")?.textContent).toContain("pk_live_9f4a2c8e1b");
    expect(second.host.querySelector("header")?.textContent).toContain("Acme iOS");
  });

  it("opens each guide at the top of the page", () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
    const { host } = mountInstall("/install/ios");
    expect(scrollTo).toHaveBeenCalledWith(0, 0);

    scrollTo.mockClear();
    act(() => {
      host
        .querySelector('nav[aria-label="Install guide platforms"] a[href="/install/android"]')
        ?.dispatchEvent(new MouseEvent("click", { button: 0, bubbles: true, cancelable: true }));
    });
    expect(host.querySelector("h1")?.textContent).toBe("Tellfix for Android");
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it("leaves the shared project cache alone when the list answers after leaving", async () => {
    sessionState.status = "authenticated";
    let answer: (projects: Project[]) => void = () => undefined;
    vi.spyOn(api, "listProjects").mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { router } = mountInstall("/install/ios?project=p-ios");
    await act(() => router.navigate("/"));
    answer([ACME_IOS]);
    await flush();
    expect(cachedProjects()).toBeNull();
  });

  it("copies code snippets via CopyButton", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const { host } = mountInstall("/install/ios");
    const copyButton = host.querySelector<HTMLButtonElement>('button[aria-label="Copy snippet"]');
    expect(copyButton).not.toBeNull();

    await act(async () => {
      copyButton?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]?.[0]).toContain("Tellfix.start(projectKey:");
  });

  it("links /install index copy to active project Settings Install tab when signed in or / when unauthenticated", () => {
    const publicView = mountInstall("/install");
    expect(publicView.host.querySelector('main a[href="/"]')).not.toBeNull();

    sessionState.status = "authenticated";
    sessionState.data = { user: { id: "u1", email: "ada@example.com" } };
    setCachedProjects([ACME_IOS]);
    const signedInView = mountInstall("/install?project=p-ios");
    expect(signedInView.host.querySelector('main a[href="/projects/p-ios/settings?tab=install"]')).not.toBeNull();
  });
});

async function renderGuide(element: ReactElement, scrollWidth: number) {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(320);
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(scrollWidth);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    root.render(
      <LiveAnnouncerProvider>
        <MemoryRouter>{element}</MemoryRouter>
      </LiveAnnouncerProvider>,
    );
  });
  return [...host.querySelectorAll("pre")].map((el) => ({
    tabindex: el.getAttribute("tabindex"),
    role: el.getAttribute("role"),
    label: el.getAttribute("aria-label"),
  }));
}

describe("Install guides ScrollRegion", () => {
  const cases: Array<{ name: string; element: ReactElement; labels: string[] }> = [
    { name: "iOS", element: <InstallIOS />, labels: ["iOS setup snippet"] },
    { name: "Android", element: <InstallAndroid />, labels: ["Android setup snippet"] },
    {
      name: "Expo",
      element: <InstallExpo />,
      labels: ["Expo voice notes plugin config", "Expo setup snippet"],
    },
    { name: "React Native", element: <InstallReactNative />, labels: ["React Native setup snippet"] },
    { name: "Flutter", element: <InstallFlutter />, labels: ["Flutter setup snippet"] },
  ];

  it.each(cases)("exposes named keyboard tab stops when $name snippet blocks overflow", async ({ element, labels }) => {
    const blocks = await renderGuide(element, 640);
    expect(blocks).toEqual(labels.map((label) => ({ tabindex: "0", role: "group", label })));
  });

  it.each(cases)(
    "omits keyboard tab stops when $name snippet blocks fit without scrolling",
    async ({ element, labels }) => {
      const blocks = await renderGuide(element, 320);
      expect(blocks).toEqual(labels.map(() => ({ tabindex: null, role: null, label: null })));
    },
  );
});
