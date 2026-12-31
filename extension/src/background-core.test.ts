import {
  BUSY_ATTRIBUTE,
  EXTENSION_GLOBAL,
  OPEN_ATTRIBUTE,
  TELLFIX_EXTENSION_HOST_ID,
  TELLFIX_HOST_ID,
} from "@tellfix/widget/extension-bridge";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api, type PollResult, type ProjectSummary } from "./api.ts";
import {
  BUSY_MESSAGE,
  CAPTURES_PER_MINUTE,
  MAX_FULL_PAGE_TILES,
  collectorScriptId,
  createBackground,
  hasPageWidget,
  openWidgetTarget,
  originPattern,
  pageWidgetOpened,
  reportForm,
  SIGNED_OUT_MESSAGE,
} from "./background-core.ts";
import type {
  ExtensionApi,
  InjectionTarget,
  MessageSender,
  RegisteredContentScript,
  StorageArea,
  Tab,
} from "./browser-api.ts";
import { EXTENSION_COMMANDS } from "./manifest.ts";
import type { Status, WireReport } from "./messages.ts";

// The background against a stand-in browser and a stand-in Tellfix.

function storage(): StorageArea & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    async get(keys) {
      return Object.fromEntries(
        [keys]
          .flat()
          .filter((k) => data.has(k))
          .map((k) => [k, structuredClone(data.get(k))]),
      );
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) data.set(k, structuredClone(v));
    },
    async remove(keys) {
      for (const k of [keys].flat()) data.delete(k);
    },
  };
}

const SHOP: ProjectSummary = { id: "p-shop", name: "Shop", key: "pk_shop", allowedOrigins: ["https://shop.acme.test"] };
const STAGING: ProjectSummary = { id: "p-staging", name: "Acme staging", key: "pk_staging", allowedOrigins: [] };

interface Setup {
  tabs?: Tab[];
  /** What each MAIN-world function answers, by its name. */
  page?: Record<string, unknown>;
  polls?: PollResult[];
  signedIn?: boolean;
  dashboardUrl?: string;
  now?: () => number;
  /** The site patterns the extension has access to. */
  granted?: string[];
  portPatterns?: boolean;
}

function setup({
  tabs = [],
  page = {},
  polls = [],
  signedIn = true,
  dashboardUrl,
  now,
  granted = [],
  portPatterns,
}: Setup = {}) {
  const local = storage();
  const session = storage();
  const injected: InjectionTarget[] = [];
  const created: string[] = [];
  const grantedOrigins = new Set(granted);
  /** What was done to pages and permissions, in order. */
  const order: string[] = [];
  const badges = new Map<number, string>();
  const registeredScripts = new Map<string, RegisteredContentScript>();
  const captureVisibleTab = vi.fn(async () => "data:image/png;base64,iVBORw0KGgo=");
  const permissions = {
    contains: vi.fn(async ({ origins }: { origins: string[] }) => origins.every((o) => grantedOrigins.has(o))),
    request: vi.fn(async () => {
      throw new Error("This function must be called during a user gesture");
    }),
    remove: vi.fn(async ({ origins }: { origins: string[] }) => {
      for (const o of origins) grantedOrigins.delete(o);
      order.push(`remove ${origins.join(",")}`);
      return true;
    }),
  };
  const ext: ExtensionApi = {
    runtime: {
      id: "ext-id",
      getURL: (path) => `chrome-extension://ext-id/${path}`,
      sendMessage: async () => undefined,
      onInstalled: { addListener: () => {} },
      onMessage: { addListener: () => {} },
    },
    storage: { local, session },
    tabs: {
      get: async (id) => {
        const tab = tabs.find((t) => t.id === id);
        if (!tab) throw new Error(`No tab with id: ${id}`);
        return tab;
      },
      query: async ({ active }) => tabs.filter((t) => active === undefined || t.active === active),
      create: async ({ url }) => {
        created.push(url);
        return { id: 99, url, windowId: 1, active: true };
      },
      captureVisibleTab,
    },
    scripting: {
      async executeScript(injection) {
        injected.push(injection);
        const what = "func" in injection ? injection.func.name : injection.files.join(",");
        order.push(`${what} ${injection.target.tabId}`);
        if ("func" in injection) return [{ result: page[injection.func.name] }];
        return [{ result: undefined }];
      },
      async registerContentScripts(scripts) {
        for (const s of scripts) {
          if (registeredScripts.has(s.id)) throw new Error(`Duplicate script ID '${s.id}'`);
          registeredScripts.set(s.id, s);
        }
      },
      async unregisterContentScripts(filter) {
        for (const id of filter.ids) if (!registeredScripts.has(id)) throw new Error(`Nonexistent script ID '${id}'`);
        for (const id of filter.ids) registeredScripts.delete(id);
      },
      getRegisteredContentScripts: async () => [...registeredScripts.values()],
    },
    action: {
      setBadgeText: async ({ tabId, text }) => {
        badges.set(tabId, text);
      },
      getBadgeText: async ({ tabId }) => badges.get(tabId) ?? "",
    },
    permissions,
    commands: {
      onCommand: { addListener: () => {} },
    },
  };
  const answers = [...polls];
  const api = {
    startLogin: vi.fn(async () => ({
      device_code: "dev-1",
      user_code: "BCDF-GHJK",
      verification_uri: "https://app.tellfix.test/cli",
      verification_uri_complete: "https://app.tellfix.test/cli?code=BCDF-GHJK",
      expires_in: 600,
      interval: 5,
    })),
    pollLogin: vi.fn(async () => answers.shift() ?? { ok: false as const, error: "authorization_pending" as const }),
    account: vi.fn(async () => ({ email: "ana@acme.test", name: "Ana" })),
    projects: vi.fn(async () => [SHOP, STAGING]),
    sendReport: vi.fn<(token: string, body: FormData) => Promise<{ id: string; url?: string }>>(async () => ({
      id: "issue-1",
      url: "https://app.tellfix.test/projects/p-shop/issues/issue-1",
    })),
    revoke: vi.fn(async () => {}),
  } satisfies Api;
  if (signedIn) {
    local.data.set("token", "tfx_secret");
    local.data.set("account", { email: "ana@acme.test", name: "Ana" });
    local.data.set("projects", [SHOP, STAGING]);
  }
  // A poll waits a turn of the event loop, not its seconds.
  const sleep = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const background = createBackground({
    ext,
    api,
    clientName: "Tellfix for Chrome",
    ...(dashboardUrl && { dashboardUrl }),
    sleep,
    ...(now && { now }),
    ...(portPatterns !== undefined && { portPatterns }),
  });
  const popup = (message: unknown) =>
    background.handle(message, { id: "ext-id", url: "chrome-extension://ext-id/popup.html" });
  const fromTab = (tab: Tab, message: unknown) =>
    background.handle(message, { id: "ext-id", tab, url: tab.url } satisfies MessageSender);
  return {
    background,
    popup,
    fromTab,
    ext,
    api,
    local,
    session,
    injected,
    created,
    captureVisibleTab,
    permissions,
    grantedOrigins,
    registeredScripts,
    order,
    badges,
  };
}

/** Let a sign-in that runs on its own get to its end. */
async function settle(): Promise<void> {
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

const tab = (id: number, url: string, active = true): Tab => ({ id, url, windowId: 7, active });

describe("signing in", () => {
  it("opens the approval page, then keeps the token, the account and its projects once approved", async () => {
    const t = setup({
      signedIn: false,
      tabs: [tab(1, "https://shop.acme.test/")],
      polls: [{ ok: false, error: "authorization_pending" }],
    });
    await t.popup({ type: "sign-in" });
    expect(t.api.startLogin).toHaveBeenCalledWith("Tellfix for Chrome");
    expect(t.created).toEqual(["https://app.tellfix.test/cli?code=BCDF-GHJK"]);

    // still waiting: the popup shows the code to check
    const waiting = (await t.popup({ type: "status", tabId: 1 })) as Status;
    expect(waiting.account).toBeNull();
    expect(waiting.login).toEqual({
      userCode: "BCDF-GHJK",
      verificationUrl: "https://app.tellfix.test/cli?code=BCDF-GHJK",
    });

    t.api.pollLogin.mockResolvedValueOnce({ ok: true, token: "tfx_new" });
    await settle();
    expect(t.local.data.get("token")).toBe("tfx_new");
    expect(t.api.projects).toHaveBeenCalledWith("tfx_new");
    const done = (await t.popup({ type: "status", tabId: 1 })) as Status;
    expect(done).toMatchObject({ account: { email: "ana@acme.test" }, login: null, projects: [SHOP, STAGING] });
    // the site is listed on Shop, so Shop is picked
    expect(done.projectId).toBe("p-shop");
  });

  it("says why when the sign-in is denied", async () => {
    const t = setup({
      signedIn: false,
      tabs: [tab(1, "https://a.test/")],
      polls: [{ ok: false, error: "access_denied" }],
    });
    await t.popup({ type: "sign-in" });
    await settle();
    const status = (await t.popup({ type: "status", tabId: 1 })) as Status;
    expect(status).toMatchObject({ account: null, login: null, loginError: "The sign-in was denied in Tellfix." });
    expect(t.local.data.has("token")).toBe(false);
  });

  it("says why when the sign-in runs out", async () => {
    const t = setup({
      signedIn: false,
      tabs: [tab(1, "https://a.test/")],
      polls: [{ ok: false, error: "expired_token" }],
    });
    await t.popup({ type: "sign-in" });
    await settle();
    expect(((await t.popup({ type: "status", tabId: 1 })) as Status).loginError).toMatch(/wasn't approved in time/);
  });

  it("stops polling when the sign-in is cancelled", async () => {
    const t = setup({ signedIn: false, tabs: [tab(1, "https://a.test/")] });
    await t.popup({ type: "sign-in" });
    await t.popup({ type: "cancel-sign-in" });
    const polls = t.api.pollLogin.mock.calls.length;
    await settle();
    expect(t.api.pollLogin.mock.calls.length).toBeLessThanOrEqual(polls + 1);
    expect(((await t.popup({ type: "status", tabId: 1 })) as Status).login).toBeNull();
  });

  it("picks a waiting sign-in up again when the background restarts", async () => {
    const t = setup({ signedIn: false, polls: [{ ok: true, token: "tfx_resumed" }] });
    await t.session.set({
      login: {
        deviceCode: "dev-9",
        userCode: "WXYZ-BCDF",
        verificationUrl: "https://x",
        interval: 5,
        expiresAt: Date.now() + 60_000,
      },
    });
    await t.background.resume();
    expect(t.api.pollLogin).toHaveBeenCalledWith("dev-9");
    expect(t.local.data.get("token")).toBe("tfx_resumed");
  });

  it("signs out: forgets the token here and ends it in Tellfix", async () => {
    const t = setup({ tabs: [tab(1, "https://a.test/")] });
    await t.popup({ type: "sign-out" });
    expect(t.api.revoke).toHaveBeenCalledWith("tfx_secret");
    expect(t.local.data.has("token")).toBe(false);
    expect(((await t.popup({ type: "status", tabId: 1 })) as Status).account).toBeNull();
  });
});

describe("the project for a site", () => {
  it("remembers the pick per site, and offers the last pick on a new one", async () => {
    const t = setup({ tabs: [tab(1, "https://shop.acme.test/cart"), tab(2, "https://preview.acme.dev/")] });
    // nothing to go on for the preview site yet
    expect(((await t.popup({ type: "status", tabId: 2 })) as Status).projectId).toBeNull();

    await t.popup({ type: "choose-project", tabId: 1, projectId: "p-staging" });
    expect(t.local.data.get("memory")).toEqual({
      byOrigin: { "https://shop.acme.test": "p-staging" },
      last: "p-staging",
    });
    // the person's pick beats the project that lists the site
    expect(((await t.popup({ type: "status", tabId: 1 })) as Status).projectId).toBe("p-staging");
    expect(((await t.popup({ type: "status", tabId: 2 })) as Status).projectId).toBe("p-staging");
  });

  it("refuses a project the account doesn't have", async () => {
    const t = setup({ tabs: [tab(1, "https://a.test/")] });
    await expect(t.popup({ type: "choose-project", tabId: 1, projectId: "p-other" })).rejects.toThrow(
      /isn't in your list/,
    );
  });

  it("says when a page can't be reported on", async () => {
    const t = setup({ tabs: [tab(1, "chrome://settings/")] });
    const status = (await t.popup({ type: "status", tabId: 1 })) as Status;
    expect(status.page).toMatchObject({ ok: false });
    expect(status.hasPageWidget).toBe(false);
    await expect(t.popup({ type: "open", tabId: 1 })).rejects.toThrow(/their own pages/);
    expect(t.injected).toEqual([]);
  });

  it("probes reportable tabs for an embedded widget and returns dashboardUrl", async () => {
    const withWidget = setup({
      tabs: [tab(1, "https://has-widget.test/")],
      page: { hasPageWidget: true },
      dashboardUrl: "https://selfhosted.tellfix.test",
    });
    const found = (await withWidget.popup({ type: "status", tabId: 1 })) as Status;
    expect(found.hasPageWidget).toBe(true);
    expect(found.dashboardUrl).toBe("https://selfhosted.tellfix.test");

    const restricted = setup({ tabs: [tab(1, "https://a.test/doc.pdf")] });
    restricted.ext.scripting.executeScript = async () => {
      throw new Error("Cannot access contents of the page");
    };
    const fallback = (await restricted.popup({ type: "status", tabId: 1 })) as Status;
    expect(fallback.page).toEqual({ ok: true, origin: "https://a.test" });
    expect(fallback.hasPageWidget).toBe(false);
  });

  it("answers without the page's word when the page doesn't say in time", async () => {
    const t = setup({ tabs: [tab(1, "https://busy.test/")] });
    t.ext.scripting.executeScript = () => new Promise(() => {});
    const status = (await t.popup({ type: "status", tabId: 1 })) as Status;
    expect(status.page).toEqual({ ok: true, origin: "https://busy.test" });
    expect(status.hasPageWidget).toBe(false);
  });

  it("opens the dashboard the sign-in came from", async () => {
    const t = setup({
      signedIn: false,
      tabs: [tab(1, "https://a.test/")],
      polls: [{ ok: true, token: "tfx_new" }],
      dashboardUrl: "https://api.selfhosted.test",
    });
    expect(((await t.popup({ type: "status", tabId: 1 })) as Status).dashboardUrl).toBe("https://api.selfhosted.test");
    await t.popup({ type: "sign-in" });
    await settle();
    expect(((await t.popup({ type: "status", tabId: 1 })) as Status).dashboardUrl).toBe("https://app.tellfix.test");
  });

  it("remembers where reports go on a site with its own widget, until sign-out", async () => {
    const t = setup({
      tabs: [tab(1, "https://has-widget.test/a"), tab(2, "https://has-widget.test/b"), tab(3, "https://other.test/")],
    });
    expect(((await t.popup({ type: "status", tabId: 1 })) as Status).destination).toBeNull();
    await t.popup({ type: "choose-destination", tabId: 1, target: "extension" });
    expect(((await t.popup({ type: "status", tabId: 2 })) as Status).destination).toBe("extension");
    expect(((await t.popup({ type: "status", tabId: 3 })) as Status).destination).toBeNull();
    // kept on disk, so a restarted extension starts on the same choice
    expect(t.local.data.get("destinations")).toEqual({ "https://has-widget.test": "extension" });
    await expect(t.popup({ type: "choose-destination", tabId: 1, target: "elsewhere" })).rejects.toThrow(
      /Unknown destination/,
    );

    await t.popup({ type: "sign-out" });
    expect(t.local.data.has("destinations")).toBe(false);
    expect(((await t.popup({ type: "status", tabId: 1 })) as Status).destination).toBeNull();
    await expect(t.popup({ type: "choose-destination", tabId: 1, target: "page" })).rejects.toThrow(SIGNED_OUT_MESSAGE);
  });

  it("keeps the token when the account can't be read yet, and reads it later", async () => {
    const t = setup({
      signedIn: false,
      tabs: [tab(1, "https://shop.acme.test/")],
      polls: [{ ok: true, token: "tfx_new" }],
    });
    t.api.account.mockRejectedValueOnce(new Error("Failed to fetch"));
    await t.popup({ type: "sign-in" });
    await settle();
    expect(t.local.data.get("token")).toBe("tfx_new");
    expect(t.session.data.get("loginError")).toBe("Failed to fetch");

    const status = (await t.popup({ type: "status", tabId: 1 })) as Status;
    expect(status.account).toEqual({ email: "ana@acme.test", name: "Ana" });
    expect(status.projectId).toBe("p-shop");
    expect(status.projectsLoaded).toBe(true);
    expect(status.loginError).toBeNull();
    expect(status.projectsError).toBeNull();
  });

  it("reports projectsLoaded: false and projectsError when api.projects() fails after api.account() succeeds, and retries on reopen", async () => {
    const t = setup({
      signedIn: false,
      tabs: [tab(1, "https://shop.acme.test/")],
      polls: [{ ok: true, token: "tfx_new" }],
    });
    t.api.projects.mockRejectedValueOnce(new Error("Could not reach Tellfix."));
    await t.popup({ type: "sign-in" });
    await settle();
    expect(t.local.data.get("account")).toEqual({ email: "ana@acme.test", name: "Ana" });
    expect(t.local.data.has("projects")).toBe(false);
    expect(t.session.data.get("projectsError")).toBe("Could not reach Tellfix.");
    expect(t.session.data.has("loginError")).toBe(false);

    // Reopening while the API still fails retries and reports projectsLoaded: false with projectsError
    t.api.projects.mockRejectedValueOnce(new Error("Could not reach Tellfix."));
    const failed = (await t.popup({ type: "status", tabId: 1 })) as Status;
    expect(failed.account).toEqual({ email: "ana@acme.test", name: "Ana" });
    expect(failed.projects).toEqual([]);
    expect(failed.projectsLoaded).toBe(false);
    expect(failed.projectsError).toBe("Could not reach Tellfix.");
    expect(failed.loginError).toBeNull();

    // Reopening once the API recovers loads projects and clears projectsError
    const recovered = (await t.popup({ type: "status", tabId: 1 })) as Status;
    expect(recovered.projects).toEqual([SHOP, STAGING]);
    expect(recovered.projectsLoaded).toBe(true);
    expect(recovered.projectsError).toBeNull();
    expect(recovered.projectId).toBe("p-shop");
  });

  it("says something when a failed load's error has no text of its own", async () => {
    const t = setup({
      signedIn: false,
      tabs: [tab(1, "https://shop.acme.test/")],
      polls: [{ ok: true, token: "tfx_new" }],
    });
    t.api.projects.mockRejectedValue(Object.assign(new Error("blank"), { message: "" }));
    await t.popup({ type: "sign-in" });
    await settle();
    const status = (await t.popup({ type: "status", tabId: 1 })) as Status;
    expect(status.projectsError).toBe("Couldn't load your Tellfix projects. Try again.");
  });

  it("distinguishes a verified empty project list from a failed load and clears projectsError on sign-out", async () => {
    const t = setup({
      signedIn: false,
      tabs: [tab(1, "https://a.test/")],
      polls: [{ ok: true, token: "tfx_new" }],
    });
    t.api.projects.mockRejectedValueOnce(new Error("Temporary outage"));
    await t.popup({ type: "sign-in" });
    await settle();
    expect(t.session.data.get("projectsError")).toBe("Temporary outage");

    // Reopening when the API returns [] sets projectsLoaded: true and clears projectsError
    t.api.projects.mockResolvedValueOnce([]);
    const empty = (await t.popup({ type: "status", tabId: 1 })) as Status;
    expect(empty.projects).toEqual([]);
    expect(empty.projectsLoaded).toBe(true);
    expect(empty.projectsError).toBeNull();

    // Signing out clears any stored projectsError
    await t.session.set({ projectsError: "Stale error" });
    await t.popup({ type: "sign-out" });
    expect(t.session.data.has("projectsError")).toBe(false);
  });

  const REFUSED = () => new ApiError("Unauthorized", 401);
  const statusOf = async (t: ReturnType<typeof setup>, load?: false) =>
    (await t.popup({ type: "status", tabId: 1, load })) as Status;
  /** Signed in, with the projects still to load. */
  const withoutProjects = () => {
    const t = setup({ tabs: [tab(1, "https://shop.acme.test/")] });
    t.local.data.delete("projects");
    return t;
  };

  it("says why it signed out when Tellfix refuses the token while the popup loads", async () => {
    const t = withoutProjects();
    t.api.projects.mockRejectedValueOnce(REFUSED());
    const status = await statusOf(t);
    expect(status.account).toBeNull();
    expect(status.loginError).toBe(SIGNED_OUT_MESSAGE);
  });

  it("reads the status without asking Tellfix when told not to load", async () => {
    const t = withoutProjects();
    t.api.projects.mockRejectedValueOnce(new Error("Offline"));
    await expect(t.popup({ type: "refresh-projects" })).rejects.toThrow("Offline");
    const status = await statusOf(t, false);
    expect(status).toMatchObject({ projectsLoaded: false, projectsError: "Offline" });
    expect(t.api.projects).toHaveBeenCalledTimes(1);
  });

  it("shows only the last thing that went wrong", async () => {
    const t = withoutProjects();
    t.local.data.delete("account");
    t.api.projects.mockRejectedValueOnce(new Error("Offline"));
    await t.popup({ type: "refresh-projects" }).catch(() => undefined);
    t.api.account.mockRejectedValueOnce(new Error("Tellfix answered 500"));
    expect(await statusOf(t)).toMatchObject({ loginError: "Tellfix answered 500", projectsError: null });
    t.api.projects.mockRejectedValueOnce(new Error("Offline"));
    await t.popup({ type: "refresh-projects" }).catch(() => undefined);
    expect(await statusOf(t, false)).toMatchObject({ loginError: null, projectsError: "Offline" });
  });

  it("keeps what an old session's request answers out of the next one", async () => {
    const t = withoutProjects();
    const late: { resolve: (p: (typeof SHOP)[]) => void; reject: (e: Error) => void }[] = [];
    const slow = () => new Promise<(typeof SHOP)[]>((resolve, reject) => void late.push({ resolve, reject }));
    t.api.projects.mockImplementationOnce(slow).mockImplementationOnce(slow).mockImplementationOnce(slow);
    const open = [statusOf(t), statusOf(t), statusOf(t)];
    await settle();
    await t.popup({ type: "sign-out" });

    late[0]!.resolve([SHOP]);
    await settle();
    expect(t.local.data.has("projects")).toBe(false);

    // Someone else signs in, and the old token's refusals arrive.
    t.local.data.set("token", "tfx_bob");
    late[1]!.reject(REFUSED());
    late[2]!.reject(new Error("Offline"));
    await Promise.all(open);
    expect(t.local.data.get("token")).toBe("tfx_bob");
    expect(t.session.data.has("projectsError")).toBe(false);
    expect(t.session.data.has("loginError")).toBe(false);
  });

  it("signs out here when Tellfix no longer takes the token", async () => {
    const t = setup({ tabs: [tab(1, "https://a.test/")] });
    t.api.projects.mockRejectedValueOnce(new ApiError("This token is not valid", 401));
    await expect(t.popup({ type: "refresh-projects" })).rejects.toThrow(SIGNED_OUT_MESSAGE);
    expect(t.local.data.has("token")).toBe(false);
  });
});

describe("opening the widget", () => {
  it("injects the relay and the widget, then opens it for the project", async () => {
    const shop = tab(1, "https://shop.acme.test/");
    const t = setup({ tabs: [shop], page: { pageWidgetOpened: false, hasExtensionWidget: false } });
    expect(await t.popup({ type: "open", tabId: 1 })).toEqual({ opened: "extension" });

    expect(
      t.injected.map((i) => ("files" in i ? `${i.world ?? "ISOLATED"} ${i.files[0]}` : `MAIN ${i.func.name}`)),
    ).toEqual([
      "MAIN pageWidgetOpened",
      "MAIN anyWidgetBusy",
      "ISOLATED content.js",
      "MAIN hasExtensionWidget",
      "MAIN widget-ext.js",
      "MAIN openExtensionWidget",
    ]);
    const last = t.injected.at(-1)!;
    const { key } = (t.session.data.get("opened") as Record<string, { projectId: string; key: string }>)["1"]!;
    expect(key).toMatch(/^[\w-]{36}$/);
    expect("args" in last && last.args).toEqual([
      "tellfix.extension",
      { projectId: "p-shop", projectName: "Shop", key },
    ]);
    expect(t.session.data.get("opened")).toEqual({
      "1": { projectId: "p-shop", key, accountEmail: "ana@acme.test" },
    });

    // a second click hands the widget a new key, and the old one stops working
    await t.popup({ type: "open", tabId: 1 });
    await expect(t.fromTab(shop, { type: "capture", key })).rejects.toThrow(/Click the Tellfix button/);
  });

  it("doesn't inject the widget twice on a second click", async () => {
    const t = setup({
      tabs: [tab(1, "https://shop.acme.test/")],
      page: { pageWidgetOpened: false, hasExtensionWidget: true },
    });
    await t.popup({ type: "open", tabId: 1 });
    expect(t.injected.some((i) => "files" in i && i.files[0] === "widget-ext.js")).toBe(false);
  });

  it("opens the page's own Tellfix widget instead, signed in or not", async () => {
    const t = setup({ signedIn: false, tabs: [tab(1, "https://has-widget.test/")], page: { pageWidgetOpened: true } });
    expect(await t.popup({ type: "open", tabId: 1 })).toEqual({ opened: "page" });
    expect(t.injected).toHaveLength(1);
  });

  it("opens the extension widget when target is 'extension', even if the page has its own widget", async () => {
    const t = setup({
      tabs: [tab(1, "https://shop.acme.test/")],
      page: { pageWidgetOpened: true, hasExtensionWidget: false },
    });
    expect(await t.popup({ type: "open", tabId: 1, target: "extension" })).toEqual({ opened: "extension" });
    expect(
      t.injected.map((i) => ("files" in i ? `${i.world ?? "ISOLATED"} ${i.files[0]}` : `MAIN ${i.func.name}`)),
    ).toEqual([
      "MAIN anyWidgetBusy",
      "ISOLATED content.js",
      "MAIN hasExtensionWidget",
      "MAIN widget-ext.js",
      "MAIN openExtensionWidget",
    ]);
  });

  it("opens only the page widget when target is 'page', and errors if none is present", async () => {
    const present = setup({
      signedIn: false,
      tabs: [tab(1, "https://has-widget.test/")],
      page: { pageWidgetOpened: true },
    });
    expect(await present.popup({ type: "open", tabId: 1, target: "page" })).toEqual({ opened: "page" });
    expect(present.injected).toHaveLength(1);

    const missing = setup({ tabs: [tab(1, "https://shop.acme.test/")], page: { pageWidgetOpened: false } });
    await expect(missing.popup({ type: "open", tabId: 1, target: "page" })).rejects.toThrow(
      /widget isn't available anymore/,
    );
    expect(missing.injected).toHaveLength(1);

    // signed out, there is no project to fall back on
    const out = setup({
      signedIn: false,
      tabs: [tab(1, "https://shop.acme.test/")],
      page: { pageWidgetOpened: false },
    });
    const error = await out.popup({ type: "open", tabId: 1, target: "page" }).catch((err: Error) => err.message);
    expect(error).toBe("This page's Tellfix widget isn't available anymore. Refresh the page and try again.");
  });

  it("needs a sign-in and a project", async () => {
    const out = setup({ signedIn: false, tabs: [tab(1, "https://a.test/")], page: { pageWidgetOpened: false } });
    await expect(out.popup({ type: "open", tabId: 1 })).rejects.toThrow(SIGNED_OUT_MESSAGE);

    const unsure = setup({ tabs: [tab(1, "https://a.test/")], page: { pageWidgetOpened: false } });
    await expect(unsure.popup({ type: "open", tabId: 1 })).rejects.toThrow(/Choose a project/);
  });

  it("says so when the browser won't let it onto the page", async () => {
    const t = setup({ tabs: [tab(1, "https://a.test/doc.pdf")] });
    t.ext.scripting.executeScript = async () => {
      throw new Error("Cannot access contents of the page");
    };
    await expect(t.popup({ type: "open", tabId: 1 })).rejects.toThrow(/can't run on this page/);
  });
});

describe("requests from the widget on a page", () => {
  const wire: WireReport = {
    text: "The total is wrong",
    metadata: {
      url: "https://shop.acme.test/cart",
      title: "Cart",
      viewport: { width: 1280, height: 800 },
      devicePixelRatio: 2,
      userAgent: "UA",
      language: "en",
      timezone: "UTC",
      consoleErrors: [],
    },
    screenshot: "data:image/png;base64,iVBORw0KGgo=",
  };

  async function opened(over: Setup = {}) {
    const shop = tab(1, "https://shop.acme.test/");
    const t = setup({ tabs: [shop], page: { pageWidgetOpened: false, hasExtensionWidget: false }, ...over });
    await t.popup({ type: "open", tabId: 1 });
    const { key } = (t.session.data.get("opened") as Record<string, { key: string }>)["1"]!;
    return { ...t, shop, key };
  }

  it("photographs the visible tab for the widget", async () => {
    const t = await opened();
    expect(await t.fromTab(t.shop, { type: "capture", key: t.key })).toEqual({
      dataUrl: "data:image/png;base64,iVBORw0KGgo=",
    });
    expect(t.captureVisibleTab).toHaveBeenCalledWith(7, { format: "png" });
  });

  it("tries a photo again once, after the browser's two-a-second limit", async () => {
    const t = await opened();
    t.captureVisibleTab.mockRejectedValueOnce(new Error("MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND"));
    expect(await t.fromTab(t.shop, { type: "capture", key: t.key })).toEqual({
      dataUrl: "data:image/png;base64,iVBORw0KGgo=",
    });
    expect(t.captureVisibleTab).toHaveBeenCalledTimes(2);
  });

  it("lets the widget fall back to DOM capture when the tab API is absent or denied", async () => {
    const t = await opened();
    const capture = () => t.fromTab(t.shop, { type: "capture", key: t.key });
    t.captureVisibleTab.mockRejectedValue(new Error("No permission"));
    await expect(capture()).rejects.toThrow("No permission");
    delete t.ext.tabs.captureVisibleTab;
    await expect(capture()).rejects.toThrow("Tab screenshots are unavailable");
  });

  it("throws away a picture when the tab changed while it was taken", async () => {
    const t = await opened();
    t.captureVisibleTab.mockImplementationOnce(async () => {
      t.shop.active = false;
      return "data:image/png;base64,b3RoZXI=";
    });
    await expect(t.fromTab({ ...t.shop }, { type: "capture", key: t.key })).rejects.toThrow(/Switch back/);
    // Already on another tab by the time the message arrives: no picture at all.
    await expect(t.fromTab({ ...t.shop, active: true }, { type: "capture", key: t.key })).rejects.toThrow(
      /Switch back/,
    );
    expect(t.captureVisibleTab).toHaveBeenCalledTimes(1);
  });

  it("does not photograph another tab after a failed capture", async () => {
    const t = await opened();
    t.captureVisibleTab.mockImplementationOnce(async () => {
      t.ext.tabs.get = async () => ({ ...t.shop, active: false });
      throw new Error("No permission");
    });
    await expect(t.fromTab(t.shop, { type: "capture", key: t.key })).rejects.toThrow(/Switch back/);
    expect(t.captureVisibleTab).toHaveBeenCalledTimes(1);
  });

  it("takes at most CAPTURES_PER_MINUTE screenshots of a tab a minute", async () => {
    let clock = 0;
    const t = await opened({ now: () => clock });
    for (let i = 0; i < CAPTURES_PER_MINUTE; i++) await t.fromTab(t.shop, { type: "capture", key: t.key });
    await expect(t.fromTab(t.shop, { type: "capture", key: t.key })).rejects.toThrow(/wait a minute/);
    clock += 60_000;
    expect(await t.fromTab(t.shop, { type: "capture", key: t.key })).toMatchObject({ dataUrl: expect.any(String) });
  });

  it("counts one multi-tile full-page capture as a single rate-limit event", async () => {
    const clock = 0;
    const t = await opened({ now: () => clock });
    // Take CAPTURES_PER_MINUTE - 1 single viewport captures first
    for (let i = 0; i < CAPTURES_PER_MINUTE - 1; i++) {
      await t.fromTab(t.shop, { type: "capture", key: t.key });
    }
    // One full-page capture of 5 tiles should succeed under the 1 remaining slot
    for (let tileIndex = 0; tileIndex < 5; tileIndex++) {
      await t.fromTab(t.shop, { type: "capture", key: t.key, captureId: "fp-1", tileIndex });
    }
    // The next standalone capture is now rate-limited
    await expect(t.fromTab(t.shop, { type: "capture", key: t.key })).rejects.toThrow(/wait a minute/);
    // Exceeding MAX_FULL_PAGE_TILES on the same captureId is also rate-limited
    for (let tileIndex = 5; tileIndex < MAX_FULL_PAGE_TILES; tileIndex++) {
      await t.fromTab(t.shop, { type: "capture", key: t.key, captureId: "fp-1", tileIndex });
    }
    await expect(
      t.fromTab(t.shop, { type: "capture", key: t.key, captureId: "fp-1", tileIndex: MAX_FULL_PAGE_TILES }),
    ).rejects.toThrow(/wait a minute/);
  });

  it("won't photograph a tab in the background", async () => {
    const t = await opened();
    await expect(t.fromTab({ ...t.shop, active: false }, { type: "capture", key: t.key })).rejects.toThrow(
      /Switch back/,
    );
  });

  it("serves only tabs the person opened the widget on", async () => {
    const t = await opened();
    const other = tab(2, "https://evil.test/");
    await expect(t.fromTab(other, { type: "capture", key: t.key })).rejects.toThrow(/Click the Tellfix button/);
    await expect(t.fromTab(other, { type: "report", key: t.key, report: wire })).rejects.toThrow(
      /Click the Tellfix button/,
    );
    expect(t.captureVisibleTab).not.toHaveBeenCalled();
    // nor a script on the opened tab that doesn't have the widget's key
    await expect(t.fromTab(t.shop, { type: "capture", key: "guess" })).rejects.toThrow(/Click the Tellfix button/);
    await expect(t.fromTab(t.shop, { type: "report", key: "guess", report: wire })).rejects.toThrow(
      /Click the Tellfix button/,
    );
    expect(t.api.sendReport).not.toHaveBeenCalled();
    // and a page can't send the popup's messages
    await expect(t.fromTab(t.shop, { type: "sign-out" })).rejects.toThrow(/Not a message a page may send/);
    // the popup open in a tab of its own is still the popup
    const popupTab = tab(5, "chrome-extension://ext-id/popup.html?tab=1");
    await expect(t.fromTab(popupTab, { type: "status", tabId: 1 })).resolves.toMatchObject({ projectId: "p-shop" });
  });

  it("uploads the report with the token, to the project picked in the popup", async () => {
    const t = await opened();
    expect(await t.fromTab(t.shop, { type: "report", key: t.key, report: wire })).toEqual({
      id: "issue-1",
      url: "https://app.tellfix.test/projects/p-shop/issues/issue-1",
    });
    const [token, form] = t.api.sendReport.mock.calls[0]!;
    expect(token).toBe("tfx_secret");
    const json = JSON.parse(form.get("json") as string) as { projectKey: string; text: string };
    expect(json).toMatchObject({ projectKey: "pk_shop", text: "The total is wrong" });
    expect((form.get("screenshot") as File).type).toBe("image/png");
  });

  it("signs out and says so when the token was revoked, preserving the tab handshake for same-account retry", async () => {
    const t = await opened({ polls: [{ ok: true, token: "tfx_reauth" }] });
    t.api.sendReport.mockRejectedValueOnce(new ApiError("This token is not valid", 401));
    await expect(t.fromTab(t.shop, { type: "report", key: t.key, report: wire })).rejects.toThrow(SIGNED_OUT_MESSAGE);
    expect(t.local.data.has("token")).toBe(false);
    expect(t.session.data.get("opened")).toEqual({
      "1": { projectId: "p-shop", key: t.key, accountEmail: "ana@acme.test" },
    });

    // Retrying before signing back in returns SIGNED_OUT_MESSAGE, not a missing-project error
    await expect(t.fromTab(t.shop, { type: "report", key: t.key, report: wire })).rejects.toThrow(SIGNED_OUT_MESSAGE);
    // Signed-out capture is also blocked even though session.opened was preserved
    await expect(t.fromTab(t.shop, { type: "capture", key: t.key })).rejects.toThrow(SIGNED_OUT_MESSAGE);
    expect(t.captureVisibleTab).not.toHaveBeenCalled();

    // Signing back in as the same account allows retrying with the original handshake key
    await t.popup({ type: "sign-in" });
    await settle();
    expect(await t.fromTab(t.shop, { type: "report", key: t.key, report: wire })).toEqual({
      id: "issue-1",
      url: "https://app.tellfix.test/projects/p-shop/issues/issue-1",
    });
    expect(t.api.sendReport.mock.calls.at(-1)?.[0]).toBe("tfx_reauth");
  });

  it("rejects the old handshake key after explicit sign-out even if the same account signs back in", async () => {
    const t = await opened({ polls: [{ ok: true, token: "tfx_again" }] });
    await t.popup({ type: "sign-out" });
    expect(t.session.data.has("opened")).toBe(false);

    await t.popup({ type: "sign-in" });
    await settle();
    await expect(t.fromTab(t.shop, { type: "report", key: t.key, report: wire })).rejects.toThrow(
      /Click the Tellfix button/,
    );
    expect(t.api.sendReport).not.toHaveBeenCalled();
  });

  it("prunes and rejects a preserved handshake when a different account signs in after 401", async () => {
    const t = await opened({ polls: [{ ok: true, token: "tfx_bob" }] });
    t.api.sendReport.mockRejectedValueOnce(new ApiError("This token is not valid", 401));
    await expect(t.fromTab(t.shop, { type: "report", key: t.key, report: wire })).rejects.toThrow(SIGNED_OUT_MESSAGE);

    t.api.account.mockResolvedValueOnce({ email: "bob@acme.test", name: "Bob" });
    await t.popup({ type: "sign-in" });
    await settle();
    expect(t.session.data.has("opened")).toBe(false);
    await expect(t.fromTab(t.shop, { type: "report", key: t.key, report: wire })).rejects.toThrow(
      /Click the Tellfix button/,
    );
    expect(t.api.sendReport).toHaveBeenCalledTimes(1);
  });

  it("drops a handshake on 401 when the account was never loaded, so nobody else can resume it", async () => {
    const t = setup({ tabs: [tab(1, "https://shop.acme.test/cart")], polls: [{ ok: true, token: "tfx_bob" }] });
    t.local.data.delete("account");
    await t.popup({ type: "open", tabId: 1 });
    const { key } = (t.session.data.get("opened") as Record<string, { key: string }>)["1"]!;
    const shop = tab(1, "https://shop.acme.test/cart");
    t.api.sendReport.mockRejectedValueOnce(new ApiError("This token is not valid", 401));
    await expect(t.fromTab(shop, { type: "report", key, report: wire })).rejects.toThrow(SIGNED_OUT_MESSAGE);
    expect(t.session.data.has("opened")).toBe(false);

    t.api.account.mockResolvedValueOnce({ email: "bob@acme.test", name: "Bob" });
    await t.popup({ type: "sign-in" });
    await settle();
    await expect(t.fromTab(shop, { type: "report", key, report: wire })).rejects.toThrow(/Click the Tellfix button/);
    expect(t.api.sendReport).toHaveBeenCalledTimes(1);
  });

  it("rejects and prunes a mismatched accountEmail in openedOn even if loadMissing did not run", async () => {
    const t = await opened();
    t.local.data.set("account", { email: "bob@acme.test", name: "Bob" });
    await expect(t.fromTab(t.shop, { type: "report", key: t.key, report: wire })).rejects.toThrow(
      /Click the Tellfix button/,
    );
    expect(t.session.data.has("opened")).toBe(false);
    expect(t.api.sendReport).not.toHaveBeenCalled();
  });

  it("rejects retry after 401 when the re-authenticated account no longer has access to the tab's project", async () => {
    const t = await opened({ polls: [{ ok: true, token: "tfx_reauth" }] });
    t.api.sendReport.mockRejectedValueOnce(new ApiError("This token is not valid", 401));
    await expect(t.fromTab(t.shop, { type: "report", key: t.key, report: wire })).rejects.toThrow(SIGNED_OUT_MESSAGE);

    t.api.projects.mockResolvedValueOnce([STAGING]);
    await t.popup({ type: "sign-in" });
    await settle();
    await expect(t.fromTab(t.shop, { type: "report", key: t.key, report: wire })).rejects.toThrow(
      /project is no longer in your list/,
    );
  });

  it("says so when the person lost access to the project", async () => {
    const t = await opened();
    t.api.sendReport.mockRejectedValueOnce(new ApiError("Not found", 404));
    await expect(t.fromTab(t.shop, { type: "report", key: t.key, report: wire })).rejects.toThrow(
      /can no longer report to Shop/,
    );
  });
});

describe("reportForm", () => {
  it.each([
    ["audio/webm", "voice.webm"],
    ["audio/mp4;codecs=mp4a.40.2", "voice.m4a"],
  ])("uploads a session and its %s voice clip with matching filenames", (mime, filename) => {
    const form = reportForm("pk_shop", {
      kind: "feature",
      importance: "important",
      text: "Export as CSV",
      metadata: {
        url: "u",
        title: "t",
        viewport: { width: 1, height: 1 },
        devicePixelRatio: 1,
        userAgent: "UA",
        language: "en",
        timezone: "UTC",
        consoleErrors: [],
      },
      session: "data:application/gzip;base64,H4sI",
      audio: `data:${mime};base64,GkXf`,
    });
    expect(JSON.parse(form.get("json") as string)).toMatchObject({
      projectKey: "pk_shop",
      kind: "feature",
      importance: "important",
    });
    expect((form.get("session") as File).name).toBe("session.json.gz");
    expect(form.get("audio")).toMatchObject({ name: filename, type: mime.split(";")[0] });
    expect(form.get("screenshot")).toBeNull();
    expect(form.getAll("attachments")).toEqual([]);
  });

  it("uploads each attached file under the name it had", async () => {
    const form = reportForm("pk_shop", {
      text: "See the trace",
      metadata: {
        url: "u",
        title: "t",
        viewport: { width: 1, height: 1 },
        devicePixelRatio: 1,
        userAgent: "UA",
        language: "en",
        timezone: "UTC",
        consoleErrors: [],
      },
      attachments: [
        { name: "trace.har", data: `data:application/json;base64,${btoa("{}")}` },
        { name: "app.log", data: `data:text/plain;base64,${btoa("boom")}` },
      ],
    });
    const files = form.getAll("attachments") as File[];
    expect(files.map((f) => [f.name, f.type, f.size])).toEqual([
      ["trace.har", "application/json", 2],
      ["app.log", "text/plain", 4],
    ]);
  });
});

describe("page probes against a real DOM", () => {
  const clearPage = () => {
    document.getElementById(TELLFIX_HOST_ID)?.remove();
    document.getElementById(TELLFIX_EXTENSION_HOST_ID)?.remove();
    Reflect.deleteProperty(window, "Tellfix");
    Reflect.deleteProperty(window, Symbol.for(EXTENSION_GLOBAL));
  };

  afterEach(clearPage);

  function mountEmbeddedHost(): HTMLElement {
    const el = document.createElement("div");
    el.id = TELLFIX_HOST_ID;
    el.setAttribute("data-tellfix-host", "");
    document.body.appendChild(el);
    return el;
  }

  function mountExtensionHost(): HTMLElement {
    const el = document.createElement("div");
    el.id = TELLFIX_EXTENSION_HOST_ID;
    el.setAttribute("data-tellfix-host", "");
    document.body.appendChild(el);
    return el;
  }

  const openPageWidget = () =>
    pageWidgetOpened(EXTENSION_GLOBAL, TELLFIX_HOST_ID, TELLFIX_EXTENSION_HOST_ID, BUSY_ATTRIBUTE);
  const openTarget = () => openWidgetTarget(TELLFIX_HOST_ID, TELLFIX_EXTENSION_HOST_ID, OPEN_ATTRIBUTE);

  /** A background whose page functions run on this document. */
  function onThisPage() {
    const t = setup({ tabs: [tab(1, "https://shop.acme.test/")] });
    t.ext.scripting.executeScript = async (injection) => {
      t.injected.push(injection);
      if ("files" in injection) return [{ result: undefined }];
      return [{ result: (injection.func as (...args: unknown[]) => unknown)(...(injection.args ?? [])) }];
    };
    return t;
  }

  it("keeps detecting the embedded widget even after Symbol.for(EXTENSION_GLOBAL) is set", () => {
    const pageOpen = vi.fn();
    Reflect.set(window, "Tellfix", { open: pageOpen });
    mountEmbeddedHost();
    expect(hasPageWidget(TELLFIX_HOST_ID)).toBe(true);

    // Extension widget is injected and sets its permanent window symbol + own host
    Reflect.set(window, Symbol.for(EXTENSION_GLOBAL), { open: vi.fn(), close: vi.fn() });
    mountExtensionHost();
    expect(hasPageWidget(TELLFIX_HOST_ID)).toBe(true);
  });

  it("returns false when only the extension host exists or window.Tellfix.open is missing", () => {
    mountExtensionHost();
    Reflect.set(window, Symbol.for(EXTENSION_GLOBAL), { open: vi.fn(), close: vi.fn() });
    expect(hasPageWidget(TELLFIX_HOST_ID)).toBe(false);

    // Embedded host without window.Tellfix.open
    mountEmbeddedHost();
    expect(hasPageWidget(TELLFIX_HOST_ID)).toBe(false);

    // window.Tellfix.open without embedded host
    document.getElementById(TELLFIX_HOST_ID)?.remove();
    Reflect.set(window, "Tellfix", { open: vi.fn() });
    expect(hasPageWidget(TELLFIX_HOST_ID)).toBe(false);
  });

  it("closes an open extension widget before opening the embedded site widget", () => {
    const order: string[] = [];
    const extClose = vi.fn(() => order.push("ext.close"));
    const pageOpen = vi.fn(() => order.push("page.open"));
    mountEmbeddedHost();
    mountExtensionHost();
    Reflect.set(window, "Tellfix", { open: pageOpen });
    Reflect.set(window, Symbol.for(EXTENSION_GLOBAL), { open: vi.fn(), close: extClose });

    expect(openPageWidget()).toBe(true);
    expect(order).toEqual(["ext.close", "page.open"]);
  });

  it("does not close the extension widget when the embedded widget is absent", () => {
    const extClose = vi.fn();
    mountExtensionHost();
    Reflect.set(window, Symbol.for(EXTENSION_GLOBAL), { open: vi.fn(), close: extClose });

    expect(openPageWidget()).toBe(false);
    expect(extClose).not.toHaveBeenCalled();
  });

  it("reports which widget is currently open on the tab", () => {
    const pageHost = mountEmbeddedHost();
    const extHost = mountExtensionHost();
    expect(openTarget()).toBeNull();

    extHost.setAttribute(OPEN_ATTRIBUTE, "");
    expect(openTarget()).toBe("extension");

    extHost.removeAttribute(OPEN_ATTRIBUTE);
    pageHost.setAttribute(OPEN_ATTRIBUTE, "");
    expect(openTarget()).toBe("page");
  });

  it("leaves a recording in the extension's widget alone when the site's widget is asked for", async () => {
    const extClose = vi.fn();
    const pageOpen = vi.fn();
    mountEmbeddedHost();
    const extHost = mountExtensionHost();
    Reflect.set(window, "Tellfix", { open: pageOpen });
    Reflect.set(window, Symbol.for(EXTENSION_GLOBAL), { open: vi.fn(), close: extClose });
    const t = onThisPage();

    extHost.setAttribute(BUSY_ATTRIBUTE, "");
    await expect(t.popup({ type: "open", tabId: 1, target: "page" })).rejects.toThrow(BUSY_MESSAGE);
    expect(extClose).not.toHaveBeenCalled();
    expect(pageOpen).not.toHaveBeenCalled();

    extHost.removeAttribute(BUSY_ATTRIBUTE);
    expect(await t.popup({ type: "open", tabId: 1, target: "page" })).toEqual({ opened: "page" });
    expect(extClose).toHaveBeenCalledTimes(1);
  });

  it("leaves a recording in the site's widget alone when the extension's is asked for", async () => {
    const pageHost = mountEmbeddedHost();
    const extOpen = vi.fn();
    Reflect.set(window, "Tellfix", { open: vi.fn(), close: vi.fn() });
    Reflect.set(window, Symbol.for(EXTENSION_GLOBAL), { open: extOpen, close: vi.fn() });
    const t = onThisPage();

    pageHost.setAttribute(BUSY_ATTRIBUTE, "");
    await expect(t.popup({ type: "open", tabId: 1, target: "extension" })).rejects.toThrow(BUSY_MESSAGE);
    expect(extOpen).not.toHaveBeenCalled();
    expect(t.session.data.get("opened")).toBeUndefined();

    pageHost.removeAttribute(BUSY_ATTRIBUTE);
    expect(await t.popup({ type: "open", tabId: 1, target: "extension" })).toEqual({ opened: "extension" });
  });

  it("doesn't move the extension's own recording to another project", async () => {
    const extHost = mountExtensionHost();
    const extOpen = vi.fn();
    Reflect.set(window, Symbol.for(EXTENSION_GLOBAL), { open: extOpen, close: vi.fn() });
    const t = onThisPage();
    await t.popup({ type: "open", tabId: 1, target: "extension" });
    const before = t.session.data.get("opened");

    extHost.setAttribute(BUSY_ATTRIBUTE, "");
    await t.popup({ type: "choose-project", tabId: 1, projectId: STAGING.id });
    await expect(t.popup({ type: "open", tabId: 1, target: "extension" })).rejects.toThrow(BUSY_MESSAGE);
    // still the first project's, so the recording goes where it was started for
    expect(t.session.data.get("opened")).toEqual(before);
    expect(extOpen).toHaveBeenCalledTimes(1);

    // the same project again only brings the widget up
    await t.popup({ type: "choose-project", tabId: 1, projectId: SHOP.id });
    await t.popup({ type: "open", tabId: 1, target: "extension" });
    expect(extOpen).toHaveBeenCalledTimes(2);
  });

  it("keeps destination probing and switching working through createBackground against a real DOM", async () => {
    const pageHost = mountEmbeddedHost();
    let extHost: HTMLElement | null = null;
    const pageOpen = vi.fn(() => pageHost.setAttribute(OPEN_ATTRIBUTE, ""));
    const pageClose = vi.fn(() => pageHost.removeAttribute(OPEN_ATTRIBUTE));
    Reflect.set(window, "Tellfix", { open: pageOpen, close: pageClose });

    const t = setup({ tabs: [tab(1, "https://shop.acme.test/")] });
    // Execute MAIN-world probe/open functions against the real jsdom window
    t.ext.scripting.executeScript = async (injection) => {
      t.injected.push(injection);
      if ("files" in injection) {
        if (injection.files[0] === "widget-ext.js") {
          extHost = mountExtensionHost();
          Reflect.set(window, Symbol.for(EXTENSION_GLOBAL), {
            open: () => {
              pageClose();
              extHost?.setAttribute(OPEN_ATTRIBUTE, "");
            },
            close: () => {
              extHost?.removeAttribute(OPEN_ATTRIBUTE);
            },
          });
        }
        return [{ result: undefined }];
      }
      const result = (injection.func as (...args: unknown[]) => unknown)(...(injection.args ?? []));
      return [{ result }];
    };

    // 1. Open extension widget on a page with an embedded widget
    expect(await t.popup({ type: "open", tabId: 1, target: "extension" })).toEqual({ opened: "extension" });
    expect(pageClose).toHaveBeenCalledTimes(1);

    // 2. Reopen popup: embedded widget is still detected, and extension is reported as currently open
    const afterExt = (await t.popup({ type: "status", tabId: 1 })) as Status;
    expect(afterExt.hasPageWidget).toBe(true);
    expect(afterExt.openTarget).toBe("extension");

    // 3. Switch to this site's widget: closes extension widget and opens embedded site widget
    expect(await t.popup({ type: "open", tabId: 1, target: "page" })).toEqual({ opened: "page" });
    expect(pageOpen).toHaveBeenCalledTimes(1);
    expect(extHost!.hasAttribute(OPEN_ATTRIBUTE)).toBe(false);

    // 4. Reopen popup: embedded widget is still detected and reported as currently open
    const afterPage = (await t.popup({ type: "status", tabId: 1 })) as Status;
    expect(afterPage.hasPageWidget).toBe(true);
    expect(afterPage.openTarget).toBe("page");
  });
});

describe("direct capture modes and keyboard commands", () => {
  it("passes the requested start mode to openExtensionWidget when open includes mode", async () => {
    const shop = tab(1, "https://shop.acme.test/");
    const t = setup({ tabs: [shop], page: { pageWidgetOpened: false, hasExtensionWidget: false } });
    expect(await t.popup({ type: "open", tabId: 1, target: "extension", mode: "screenshot" })).toEqual({
      opened: "extension",
    });
    const last = t.injected.at(-1)!;
    const { key } = (t.session.data.get("opened") as Record<string, { key: string }>)["1"]!;
    expect("args" in last && last.args).toEqual([
      "tellfix.extension",
      { projectId: "p-shop", projectName: "Shop", key, mode: "screenshot" },
    ]);
  });

  it("routes keyboard commands to the active tab with the corresponding mode", async () => {
    const shop = tab(1, "https://shop.acme.test/");
    const t = setup({ tabs: [shop], page: { pageWidgetOpened: false, hasExtensionWidget: true } });

    await t.background.handleCommand(EXTENSION_COMMANDS.startScreenshot);
    const shotCall = t.injected.at(-1)!;
    expect("args" in shotCall && shotCall.args?.[1]).toMatchObject({ mode: "screenshot" });

    await t.background.handleCommand(EXTENSION_COMMANDS.startRecording, shop);
    const recCall = t.injected.at(-1)!;
    expect("args" in recCall && recCall.args?.[1]).toMatchObject({ mode: "record" });

    await t.background.handleCommand(EXTENSION_COMMANDS.openChooser, shop);
    const chooserCall = t.injected.at(-1)!;
    expect("args" in chooserCall && chooserCall.args?.[1]).not.toHaveProperty("mode");

    const countBefore = t.injected.length;
    await t.background.handleCommand("unknown-command", shop);
    expect(t.injected.length).toBe(countBefore);
  });
});

describe("a shortcut", () => {
  const SITE = "https://shop.acme.test";

  it("goes where the person chose to report on a site with its own widget", async () => {
    const shop = tab(1, `${SITE}/`);
    const t = setup({ tabs: [shop], page: { pageWidgetOpened: true, hasExtensionWidget: true } });
    await t.background.handleCommand(EXTENSION_COMMANDS.startScreenshot, shop);
    expect(t.order.at(-1)).toBe("pageWidgetOpened 1");

    await t.popup({ type: "choose-destination", tabId: 1, target: "extension" });
    await t.background.handleCommand(EXTENSION_COMMANDS.startScreenshot, shop);
    expect(t.order.at(-1)).toBe("openExtensionWidget 1");
  });

  it("stays with the extension's widget while that one is open, when nothing was chosen", async () => {
    const shop = tab(1, `${SITE}/`);
    const page = { pageWidgetOpened: true, hasExtensionWidget: true, openWidgetTarget: "extension" };
    const t = setup({ tabs: [shop], page });
    await t.background.handleCommand(EXTENSION_COMMANDS.openChooser, shop);
    expect(t.order).not.toContain("pageWidgetOpened 1");
    expect(t.order.at(-1)).toBe("openExtensionWidget 1");

    // the choice still wins
    await t.popup({ type: "choose-destination", tabId: 1, target: "page" });
    await t.background.handleCommand(EXTENSION_COMMANDS.openChooser, shop);
    expect(t.order.at(-1)).toBe("pageWidgetOpened 1");
  });

  it("marks the button when it can't open, until the popup opens or one works", async () => {
    const shop = tab(1, `${SITE}/`);
    const t = setup({ tabs: [shop], page: { hasExtensionWidget: true } });
    t.local.data.delete("token");
    await t.background.handleCommand(EXTENSION_COMMANDS.openChooser, shop);
    expect(t.badges.get(1)).toBe("!");
    await t.popup({ type: "status", tabId: 1 });
    expect(t.badges.get(1)).toBe("");

    await t.background.handleCommand(EXTENSION_COMMANDS.openChooser, shop);
    expect(t.badges.get(1)).toBe("!");
    t.local.data.set("token", "tfx_secret");
    await t.background.handleCommand(EXTENSION_COMMANDS.openChooser, shop);
    expect(t.badges.get(1)).toBe("");
  });

  it("persists per-tab shortcut errors in session storage across restarts and consumes them once on status", async () => {
    const first = tab(1, `${SITE}/doc.pdf`);
    const second = tab(2, `${SITE}/other`);
    const t = setup({ tabs: [first, second], page: { pageWidgetOpened: false, hasExtensionWidget: true } });
    t.ext.scripting.executeScript = async (injection) => {
      if (injection.target.tabId === 1) throw new Error("Cannot access contents of the page");
      return [{ result: "func" in injection && injection.func.name === "anyWidgetBusy" }];
    };

    await t.background.handleCommand(EXTENSION_COMMANDS.startScreenshot, first);
    await t.background.handleCommand(EXTENSION_COMMANDS.startRecording, second);
    expect(t.session.data.get("commandErrors")).toEqual({
      "1": "Tellfix can't run on this page. Browsers keep extensions off some pages, such as PDFs.",
      "2": BUSY_MESSAGE,
    });

    // A fresh background instance (MV3 service worker restart) reads the same session storage.
    const restarted = createBackground({ ext: t.ext, api: t.api, clientName: "Tellfix for Chrome" });
    const askRestarted = (message: unknown) =>
      restarted.handle(message, { id: "ext-id", url: "chrome-extension://ext-id/popup.html" });

    // Opening the popup on tab 1 consumes only tab 1's error and leaves tab 2's intact.
    const firstStatus = (await askRestarted({ type: "status", tabId: 1 })) as Status;
    expect(firstStatus.commandError).toBe(
      "Tellfix can't run on this page. Browsers keep extensions off some pages, such as PDFs.",
    );
    expect(t.session.data.get("commandErrors")).toEqual({ "2": BUSY_MESSAGE });

    // Reading status on tab 1 again returns null (one-time consumption).
    expect(((await askRestarted({ type: "status", tabId: 1 })) as Status).commandError).toBeNull();

    // Tab 2 still receives its own error, then clears commandErrors completely.
    expect(((await askRestarted({ type: "status", tabId: 2 })) as Status).commandError).toBe(BUSY_MESSAGE);
    expect(t.session.data.has("commandErrors")).toBe(false);
  });

  it("drops a shortcut's error once the tab has navigated, which takes its badge off", async () => {
    const shop = tab(1, `${SITE}/doc.pdf`);
    const t = setup({ tabs: [shop], page: { pageWidgetOpened: false, anyWidgetBusy: true } });
    await t.background.handleCommand(EXTENSION_COMMANDS.openChooser, shop);
    expect(t.session.data.get("commandErrors")).toEqual({ "1": BUSY_MESSAGE });

    // The browser forgets a tab's own badge when the tab goes to another page.
    t.badges.delete(1);
    expect(((await t.popup({ type: "status", tabId: 1 })) as Status).commandError).toBeNull();
    expect(t.session.data.has("commandErrors")).toBe(false);
  });

  it("clears stored shortcut errors on retry success, popup open, and sign-out, and falls back for blank errors", async () => {
    const shop = tab(1, `${SITE}/`);
    const t = setup({ tabs: [shop], page: { pageWidgetOpened: false, hasExtensionWidget: true } });

    // Blank error message uses the fallback copy.
    const origGet = t.ext.tabs.get;
    t.ext.tabs.get = async () => {
      throw Object.assign(new Error("blank"), { message: "" });
    };
    await t.background.handleCommand(EXTENSION_COMMANDS.openChooser, shop);
    expect(t.session.data.get("commandErrors")).toEqual({ "1": "Couldn't open Tellfix. Try again." });
    t.ext.tabs.get = origGet;

    // A successful shortcut retry clears the stored error before status() is ever read.
    await t.background.handleCommand(EXTENSION_COMMANDS.openChooser, shop);
    expect(t.session.data.has("commandErrors")).toBe(false);
    expect(((await t.popup({ type: "status", tabId: 1 })) as Status).commandError).toBeNull();

    // A successful popup open() also clears a stored shortcut error.
    await t.session.set({ commandErrors: { "1": BUSY_MESSAGE } });
    await t.popup({ type: "open", tabId: 1 });
    expect(t.session.data.has("commandErrors")).toBe(false);

    // Signing out clears all stored shortcut errors.
    await t.session.set({ commandErrors: { "1": BUSY_MESSAGE, "2": SIGNED_OUT_MESSAGE } });
    await t.popup({ type: "sign-out" });
    expect(t.session.data.has("commandErrors")).toBe(false);
  });
});

describe("auto-capture logs", () => {
  const SHOP_SITE = "https://shop.acme.test";
  const STAGING_SITE = "https://staging.acme.test";
  const granted = [originPattern(SHOP_SITE), originPattern(STAGING_SITE)];
  const tabs = [tab(1, `${SHOP_SITE}/checkout`), tab(2, `${STAGING_SITE}/`), tab(3, `${SHOP_SITE}/cart`)];
  const isOn = async (t: ReturnType<typeof setup>, tabId = 1) =>
    ((await t.popup({ type: "status", tabId })) as Status).autoCapture;
  const turn = (t: ReturnType<typeof setup>, enabled: boolean, tabId = 1) =>
    t.popup({ type: "set-log-capture", tabId, enabled });

  it("runs the collector as the site's pages load, and in the ones open now", async () => {
    const t = setup({ tabs, granted });
    expect(await isOn(t)).toBe(false);

    t.order.length = 0;
    expect(await turn(t, true)).toEqual({ enabled: true });
    expect([...t.registeredScripts.values()]).toEqual([
      {
        id: collectorScriptId(SHOP_SITE),
        matches: [`${SHOP_SITE}/*`],
        js: ["early-collector.js"],
        runAt: "document_start",
        world: "MAIN",
        persistAcrossSessions: true,
      },
    ]);
    expect(t.order).toEqual(["early-collector.js 1", "early-collector.js 3"]);
    expect(t.injected.at(-1)).toMatchObject({ world: "MAIN", injectImmediately: true });
    expect(await isOn(t)).toBe(true);
    expect(await isOn(t, 2)).toBe(false);
  });

  it("stops the open pages' logs when switched off, before it gives the access back", async () => {
    const t = setup({ tabs, granted });
    await turn(t, true);
    t.order.length = 0;
    expect(await turn(t, false)).toEqual({ enabled: false });
    expect(t.registeredScripts.size).toBe(0);
    expect(t.order).toEqual(["stopExtensionLog 1", "stopExtensionLog 3", `remove ${SHOP_SITE}/*`]);
    expect(await isOn(t)).toBe(false);
  });

  it("isn't held up by a page that doesn't answer", async () => {
    const t = setup({ tabs, granted });
    await turn(t, true);
    t.ext.scripting.executeScript = () => new Promise(() => {});
    expect(await turn(t, false)).toEqual({ enabled: false });
    expect(t.grantedOrigins.has(`${SHOP_SITE}/*`)).toBe(false);
  });

  it("still signs out when the browser won't say which scripts are registered", async () => {
    const t = setup({ tabs, granted });
    await turn(t, true);
    t.ext.scripting.getRegisteredContentScripts = () => Promise.reject(new Error("browser trouble"));
    await t.popup({ type: "sign-out" });
    expect(t.local.data.has("token")).toBe(false);
  });

  it("stops everywhere on sign-out, whatever the browser already dropped", async () => {
    const t = setup({ tabs, granted });
    await turn(t, true);
    await turn(t, true, 2);
    t.registeredScripts.delete(collectorScriptId(SHOP_SITE));
    t.order.length = 0;

    await t.popup({ type: "sign-out" });
    expect(t.registeredScripts.size).toBe(0);
    expect(t.order).toEqual([
      "stopExtensionLog 1",
      "stopExtensionLog 3",
      `remove ${SHOP_SITE}/*`,
      "stopExtensionLog 2",
      `remove ${STAGING_SITE}/*`,
    ]);
    expect(t.local.data.has("autoCaptureOrigins")).toBe(false);
  });

  it("registers the collectors an update dropped, where it still has access", async () => {
    const t = setup({ tabs, granted: [`${SHOP_SITE}/*`] });
    t.local.data.set("autoCaptureOrigins", [SHOP_SITE, STAGING_SITE]);
    await t.background.restoreAutoCapture();
    expect([...t.registeredScripts.keys()]).toEqual([collectorScriptId(SHOP_SITE)]);
    expect(await isOn(t)).toBe(true);
    expect(await isOn(t, 2)).toBe(false);
  });

  it("is on only while the collector is really registered", async () => {
    const t = setup({ tabs, granted });
    await turn(t, true);
    t.registeredScripts.clear();
    expect(await isOn(t)).toBe(false);
    // and switching it on again puts it back
    await turn(t, true);
    expect(await isOn(t)).toBe(true);
  });

  it("stays off without access to the site", async () => {
    const t = setup({ tabs });
    await expect(turn(t, true)).rejects.toThrow(/not granted/);
    expect(t.registeredScripts.size).toBe(0);
    expect(await isOn(t)).toBe(false);
  });

  it("isn't offered on an address with a port where match patterns can't name one", async () => {
    const local = [tab(1, "http://localhost:3000/"), tab(2, "http://localhost/")];
    expect(await isOn(setup({ tabs: local }))).toBe(false);
    const firefox = setup({ tabs: local, portPatterns: false });
    expect(await isOn(firefox)).toBeNull();
    expect(await isOn(firefox, 2)).toBe(false);
  });
});
