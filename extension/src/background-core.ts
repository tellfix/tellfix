import {
  dataUrlToBlob,
  EXTENSION_GLOBAL,
  TELLFIX_EXTENSION_HOST_ID,
  TELLFIX_HOST_ID,
  type ExtensionOpenConfig,
} from "@tellfix/widget/extension-bridge";
import { ApiError, type Account, type Api, type ProjectSummary } from "./api.ts";
import type { ExtensionApi, MessageSender, Tab } from "./browser-api.ts";
import { startLogin, waitForApproval, type PendingLogin } from "./login.ts";
import type { ContentMessage, OpenTarget, PopupMessage, Status, WireReport } from "./messages.ts";
import { EMPTY_MEMORY, originOf, pickProject, rememberPick, reportable, type ProjectMemory } from "./projects.ts";

// The extension's background: the one part that holds the token and talks to
// Tellfix. The popup asks it to sign in, pick a project and open the widget;
// the widget on a page asks it (through the content script) for screenshots
// and to send reports. Written against `ExtensionApi` and `Api`, so the tests
// run it without a browser; background.ts wires it to the real ones.

/** Kept on disk: who is signed in, and their projects and picks. */
interface Saved {
  token?: string;
  account?: Account;
  projects?: ProjectSummary[];
  memory?: ProjectMemory;
  /** Per site origin: where the person chose to report, when the page has
   *  its own Tellfix widget. Cleared on sign-out. */
  destinations?: Record<string, OpenTarget>;
  /** The dashboard's origin, as the last sign-in's approval page gave it. */
  dashboard?: string;
}

/** Kept until the browser closes: a sign-in in progress, and the tabs the
 *  widget was opened on. */
interface Session {
  login?: PendingLogin;
  loginError?: string;
  /** By tab id (as a string): the project the tab's reports go to, and the
   *  key the widget there was opened with. */
  opened?: Record<string, OpenedTab>;
}

interface OpenedTab {
  projectId: string;
  /** Made fresh on every open and handed to the widget, which sends it with
   *  every request. The widget shares the page's JavaScript world, so this
   *  can't stop a page that sets out to read it, but a script that merely
   *  knows the message format gets nothing. */
  key: string;
}

export interface BackgroundDeps {
  ext: ExtensionApi;
  api: Api;
  /** The token's name in the dashboard, e.g. "Tellfix for Safari". */
  clientName: string;
  /** The Tellfix dashboard, for zero-project onboarding, until a sign-in
   *  says where it is (a self-hosted API and dashboard can differ). */
  dashboardUrl?: string;
  /** How long the popup's status waits on the page to say whether it has its
   *  own widget: a busy or still-loading page must not hold the popup up. */
  probeTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** captureVisibleTab allows two calls a second; one retry after this covers
 *  a person who takes two screenshots in quick succession. */
const CAPTURE_RETRY_MS = 600;

/** Screenshots one tab may ask for a minute: more than a person takes, and
 *  a cap on what a script on the page could collect if it got the key. */
export const CAPTURES_PER_MINUTE = 10;

export const SIGNED_OUT_MESSAGE = "You're signed out of Tellfix. Click the Tellfix button to sign in again.";

export function createBackground({
  ext,
  api,
  clientName,
  dashboardUrl = "https://app.tellfix.app",
  probeTimeoutMs = 300,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
}: BackgroundDeps) {
  const local = ext.storage.local;
  const session = ext.storage.session;
  const saved = async (): Promise<Saved> =>
    (await local.get(["token", "account", "projects", "memory", "destinations", "dashboard"])) as Saved;
  const current = async (): Promise<Session> => (await session.get(["login", "loginError", "opened"])) as Session;

  /** The login this background is polling for, so a second wait for the
   *  same one (a resume racing a sign-in) doesn't start. */
  let polling: string | null = null;
  /** When each tab's recent screenshots were taken. */
  const captures = new Map<number, number[]>();

  /** Drops `login` from the session, unless a newer sign-in took its place. */
  async function forget(login: PendingLogin): Promise<void> {
    if ((await current()).login?.deviceCode === login.deviceCode) await session.remove(["login"]);
  }

  const messageOf = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

  async function signOutLocally(): Promise<void> {
    await local.remove(["token", "account", "projects", "destinations"]);
    await session.remove(["opened"]);
  }

  /** The signed-in token, or an error that says to sign in. */
  async function token(): Promise<string> {
    const { token: t } = await saved();
    if (!t) throw new Error(SIGNED_OUT_MESSAGE);
    return t;
  }

  /** Calls the API with the token, signing out here when Tellfix says the
   *  token is no good (revoked in the dashboard, or unused for 90 days). */
  async function withToken<T>(call: (t: string) => Promise<T>): Promise<T> {
    try {
      return await call(await token());
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await signOutLocally();
        throw new Error(SIGNED_OUT_MESSAGE, { cause: err });
      }
      throw err;
    }
  }

  async function refreshProjects(): Promise<ProjectSummary[]> {
    const projects = await withToken((t) => api.projects(t));
    await local.set({ projects });
    await session.remove(["loginError"]);
    return projects;
  }

  /** Who the token belongs to, and their projects. A failure keeps the
   *  token (signed in) and says what went wrong; the next popup tries again. */
  async function loadAccount(): Promise<void> {
    try {
      await local.set({ account: await withToken((t) => api.account(t)) });
      await refreshProjects();
    } catch (err) {
      await session.set({ loginError: messageOf(err, "Couldn't load your Tellfix projects. Try again.") });
    }
  }

  /** Poll for `login` until it ends, then keep its token or say why not. */
  async function finishLogin(login: PendingLogin): Promise<void> {
    if (polling === login.deviceCode) return;
    polling = login.deviceCode;
    try {
      const outcome = await waitForApproval(api, login, {
        sleep,
        now,
        stillWanted: async () => (await current()).login?.deviceCode === login.deviceCode,
        // Written on every poll: an extension API call keeps Chrome's
        // service worker from being stopped while it waits.
        onPolled: (next) => session.set({ login: next }),
      });
      if (outcome.kind === "cancelled") return;
      await forget(login);
      if (outcome.kind === "token") {
        // Kept before anything else can fail: a token made and then dropped
        // would sit unused under API tokens.
        await local.set({ token: outcome.token, ...dashboardOf(login.verificationUrl) });
        await loadAccount();
        return;
      }
      const why = {
        denied: "The sign-in was denied in Tellfix.",
        expired: "The sign-in wasn't approved in time. Try again.",
        failed: outcome.kind === "failed" ? outcome.message : "",
      }[outcome.kind];
      await session.set({ loginError: why });
    } catch (err) {
      await forget(login);
      await session.set({ loginError: messageOf(err, "Couldn't sign in. Try again.") });
    } finally {
      if (polling === login.deviceCode) polling = null;
    }
  }

  async function tabOrigin(tabId: number): Promise<{ url?: string; origin: string | null }> {
    const tab = await ext.tabs.get(tabId);
    return { url: tab.url, origin: originOf(tab.url) };
  }

  /** The project for the tab's site: the one picked for it, or the best guess. */
  async function projectFor(origin: string | null): Promise<ProjectSummary | null> {
    const { projects = [], memory = EMPTY_MEMORY } = await saved();
    return pickProject(projects, origin, memory)?.project ?? null;
  }

  async function status(tabId: number): Promise<Status> {
    if ((await saved()).token && !(await saved()).account) await loadAccount();
    const [{ token: t, account, projects = [] }, { login, loginError }] = await Promise.all([saved(), current()]);
    const { url, origin } = await tabOrigin(tabId).catch(() => ({ url: undefined, origin: null }));
    const page = reportable(url);
    const probed = page.ok ? await probePageWidget(tabId) : { hasPageWidget: false, openTarget: null };
    const { destinations = {}, dashboard } = await saved();
    return {
      account: t ? (account ?? { email: "", name: null }) : null,
      login: login ? { userCode: login.userCode, verificationUrl: login.verificationUrl } : null,
      loginError: loginError ?? null,
      projects,
      projectId: t ? ((await projectFor(origin))?.id ?? null) : null,
      page: page.ok ? { ok: true, origin } : page,
      hasPageWidget: probed.hasPageWidget,
      openTarget: probed.openTarget,
      destination: t && origin ? (destinations[origin] ?? null) : null,
      dashboardUrl: dashboard ?? dashboardUrl,
    };
  }

  /** Whether the tab has its own Tellfix widget, and which widget (if any) is
   *  currently open on the tab; defaults to false/null when the page can't be
   *  scripted or doesn't answer in time. */
  async function probePageWidget(tabId: number): Promise<{ hasPageWidget: boolean; openTarget: OpenTarget | null }> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<{ hasPageWidget: boolean; openTarget: OpenTarget | null }>((resolve) => {
      timer = setTimeout(() => resolve({ hasPageWidget: false, openTarget: null }), probeTimeoutMs);
    });
    const probe = Promise.all([
      ext.scripting
        .executeScript({ target: { tabId }, world: "MAIN", func: hasPageWidget, args: [TELLFIX_HOST_ID] })
        .then(([probed]) => probed?.result === true)
        .catch(() => false),
      ext.scripting
        .executeScript({
          target: { tabId },
          world: "MAIN",
          func: openWidgetTarget,
          args: [TELLFIX_HOST_ID, TELLFIX_EXTENSION_HOST_ID],
        })
        .then(([probed]) => (probed?.result === "page" || probed?.result === "extension" ? probed.result : null))
        .catch(() => null),
    ]).then(([embedded, openTarget]) => ({ hasPageWidget: embedded, openTarget }));
    try {
      return await Promise.race([probe, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function signIn(): Promise<void> {
    const login = await startLogin(api, clientName, now());
    await session.set({ login });
    await session.remove(["loginError"]);
    await ext.tabs.create({ url: login.verificationUrl });
    void finishLogin(login);
  }

  async function signOut(): Promise<void> {
    const { token: t } = await saved();
    await session.remove(["login", "loginError"]);
    await signOutLocally();
    // Best effort: signed out here either way, and the dashboard can revoke it.
    if (t) await api.revoke(t).catch(() => undefined);
  }

  async function chooseProject(tabId: number, projectId: string): Promise<void> {
    const { projects = [], memory = EMPTY_MEMORY } = await saved();
    if (!projects.some((p) => p.id === projectId))
      throw new Error("That project isn't in your list. Reopen the popup.");
    const { origin } = await tabOrigin(tabId);
    await local.set({ memory: rememberPick(memory, origin, projectId) });
  }

  async function chooseDestination(tabId: number, target: OpenTarget): Promise<void> {
    if (target !== "page" && target !== "extension") throw new Error("Unknown destination");
    await token();
    const { origin } = await tabOrigin(tabId);
    if (!origin) return;
    const { destinations = {} } = await saved();
    await local.set({ destinations: { ...destinations, [origin]: target } });
  }

  /** Put the widget on the tab and open it; or, when requested (or when no
   *  target is specified and the page has its own widget), open the page's
   *  Tellfix widget instead. */
  async function open(tabId: number, destination?: OpenTarget): Promise<{ opened: OpenTarget }> {
    const { url, origin } = await tabOrigin(tabId);
    const page = reportable(url);
    if (!page.ok) throw new Error(page.reason);
    const target = { tabId };
    const inject = async <T>(run: () => Promise<T>): Promise<T> => {
      try {
        return await run();
      } catch (err) {
        throw new Error("Tellfix can't run on this page. Browsers keep extensions off some pages, such as PDFs.", {
          cause: err,
        });
      }
    };

    if (destination !== "extension") {
      // A page with its own widget reports to its own project, signed in or not.
      const [own] = await inject(() =>
        ext.scripting.executeScript({
          target,
          world: "MAIN",
          func: pageWidgetOpened,
          args: [EXTENSION_GLOBAL, TELLFIX_HOST_ID],
        }),
      );
      if (own?.result === true) return { opened: "page" };
      if (destination === "page") {
        const { token: t } = await saved();
        throw new Error(
          t
            ? "This page's Tellfix widget isn't available anymore. Refresh the page or report to your project."
            : "This page's Tellfix widget isn't available anymore. Refresh the page and try again.",
        );
      }
    }

    await token();
    const project = await projectFor(origin);
    if (!project) throw new Error("Choose a project to report to first.");
    // Remembered before the widget arrives, so its first request finds it.
    const key = crypto.randomUUID();
    const { opened = {} } = await current();
    await session.set({ opened: { ...opened, [String(tabId)]: { projectId: project.id, key } } });
    await inject(async () => {
      await ext.scripting.executeScript({ target, files: ["content.js"] });
      const [loaded] = await ext.scripting.executeScript({
        target,
        world: "MAIN",
        func: hasExtensionWidget,
        args: [EXTENSION_GLOBAL],
      });
      if (loaded?.result !== true)
        await ext.scripting.executeScript({ target, world: "MAIN", files: ["widget-ext.js"] });
      const config: ExtensionOpenConfig = { projectId: project.id, projectName: project.name, key };
      await ext.scripting.executeScript({
        target,
        world: "MAIN",
        func: openExtensionWidget,
        args: [EXTENSION_GLOBAL, config],
      });
    });
    return { opened: "extension" };
  }

  /** The project a tab's widget reports to, for a request from that tab
   *  that carries the key the widget was opened with. */
  async function openedOn(
    sender: MessageSender,
    key: string,
  ): Promise<{ tab: Tab & { id: number }; projectId: string }> {
    const tab = sender.tab;
    const opened = tab?.id === undefined ? undefined : (await current()).opened?.[String(tab.id)];
    if (!tab || tab.id === undefined || !opened || opened.key !== key) {
      throw new Error("Click the Tellfix button to report on this page.");
    }
    return { tab: { ...tab, id: tab.id }, projectId: opened.projectId };
  }

  async function capture(sender: MessageSender, key: string): Promise<{ dataUrl: string }> {
    const { tab } = await openedOn(sender, key);
    if (!tab.active) throw new Error("Switch back to the tab to take its screenshot.");
    // A rejected source tells the widget to render the viewport from the DOM.
    if (!ext.tabs.captureVisibleTab) throw new Error("Tab screenshots are unavailable in this browser.");
    // The browser photographs whichever tab is on screen, so check that it is
    // still this one, before the picture and again after it.
    const onScreen = async () => {
      const now = await ext.tabs.get(tab.id);
      if (!now.active || now.windowId !== tab.windowId)
        throw new Error("Switch back to the tab to take its screenshot.");
    };
    const recent = (captures.get(tab.id) ?? []).filter((at) => now() - at < 60_000);
    if (recent.length >= CAPTURES_PER_MINUTE)
      throw new Error("That's a lot of screenshots: wait a minute and try again.");
    captures.set(tab.id, [...recent, now()]);
    await onScreen();
    let dataUrl: string;
    try {
      dataUrl = await ext.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    } catch {
      // Too many captures in a second, or Safari said no. Try once more.
      await sleep(CAPTURE_RETRY_MS);
      await onScreen();
      dataUrl = await ext.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    }
    await onScreen();
    return { dataUrl };
  }

  async function report(sender: MessageSender, key: string, wire: WireReport): Promise<{ id: string }> {
    const { projectId } = await openedOn(sender, key);
    const { projects = [] } = await saved();
    const project = projects.find((p) => p.id === projectId);
    if (!project) throw new Error("That project is no longer in your list. Click the Tellfix button to choose again.");
    try {
      return await withToken((t) => api.sendReport(t, reportForm(project.key, wire)));
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        throw new Error(
          `You can no longer report to ${project.name}. Click the Tellfix button to choose another project.`,
          {
            cause: err,
          },
        );
      }
      throw err;
    }
  }

  return {
    /** Answer one runtime message. Popup messages must come from the
     *  extension's own pages, content messages from a content script. */
    async handle(message: unknown, sender: MessageSender): Promise<unknown> {
      const m = message as PopupMessage | ContentMessage;
      if (sender.id !== undefined && sender.id !== ext.runtime.id) throw new Error("Not from this extension");
      const ownPage = sender.url?.startsWith(ext.runtime.getURL("")) === true;
      if (!ownPage) {
        if (m.type === "capture") return capture(sender, m.key);
        if (m.type === "report") return report(sender, m.key, m.report);
        throw new Error("Not a message a page may send");
      }
      switch (m.type) {
        case "status":
          return status(m.tabId);
        case "sign-in":
          return signIn();
        case "cancel-sign-in":
          return session.remove(["login"]);
        case "sign-out":
          return signOut();
        case "refresh-projects":
          return refreshProjects();
        case "choose-project":
          return chooseProject(m.tabId, m.projectId);
        case "choose-destination":
          return chooseDestination(m.tabId, m.target);
        case "open":
          return open(m.tabId, m.target);
        default:
          throw new Error("Unknown message");
      }
    },

    /** Pick up a sign-in that was waiting when the background last stopped. */
    async resume(): Promise<void> {
      const { login } = await current();
      if (login) await finishLogin(login);
    },
  };
}

/** The dashboard origin from a sign-in's approval page, to keep. */
function dashboardOf(verificationUrl: string): { dashboard?: string } {
  const origin = originOf(verificationUrl);
  return origin ? { dashboard: origin } : {};
}

/** The upload, as /ingest takes it, for the project with `projectKey`. */
export function reportForm(projectKey: string, wire: WireReport): FormData {
  const form = new FormData();
  form.append(
    "json",
    JSON.stringify({
      projectKey,
      kind: wire.kind,
      importance: wire.importance,
      region: wire.region,
      text: wire.text,
      metadata: wire.metadata,
    }),
  );
  if (wire.screenshot) form.append("screenshot", dataUrlToBlob(wire.screenshot), "screenshot.png");
  if (wire.session) {
    const session = dataUrlToBlob(wire.session);
    form.append("session", session, session.type.includes("gzip") ? "session.json.gz" : "session.json");
  }
  if (wire.audio) {
    const audio = dataUrlToBlob(wire.audio);
    // Safari's MediaRecorder can produce MP4 instead of WebM.
    form.append("audio", audio, audio.type === "audio/mp4" ? "voice.m4a" : "voice.webm");
  }
  return form;
}

// Run in the page's own world by scripting.executeScript, which sends each as
// source text: they can use nothing from this file, only their arguments.

/** Checks whether the page has its own mounted Tellfix widget without
 *  opening it. The extension widget uses `#tellfix-extension-widget`, so
 *  checking `window.Tellfix.open` and `#tellfix-widget` stays accurate even
 *  after the extension widget has been injected on the same tab. */
export function hasPageWidget(hostId = "tellfix-widget"): boolean {
  const own = (window as unknown as { Tellfix?: { open?: () => void } }).Tellfix;
  if (typeof own?.open !== "function") return false;
  return Boolean(document.getElementById(hostId));
}

/** Opens the page's own Tellfix widget when it is mounted on the page (a
 *  snippet missing its settings publishes window.Tellfix but mounts nothing),
 *  closing any open extension widget panel first so the two never overlap. */
export function pageWidgetOpened(key: string, hostId = "tellfix-widget"): boolean {
  const own = (window as unknown as { Tellfix?: { open?: () => void } }).Tellfix;
  if (typeof own?.open !== "function") return false;
  if (!document.getElementById(hostId)) return false;
  const ext = Reflect.get(window, Symbol.for(key)) as { close?: () => void } | undefined;
  if (typeof ext?.close === "function") {
    try {
      ext.close();
    } catch {
      // Never block opening the site's widget if closing the extension panel fails.
    }
  }
  own.open();
  return true;
}

/** Reports which widget (extension or embedded site widget) currently has an
 *  open panel on the tab, or null if neither is open. */
export function openWidgetTarget(
  pageHostId = "tellfix-widget",
  extHostId = "tellfix-extension-widget",
): OpenTarget | null {
  const isOpen = (id: string): boolean => {
    const el = document.getElementById(id);
    if (!el) return false;
    if (el.getAttribute("data-tellfix-open") === "true" || el.getAttribute("aria-modal") === "true") return true;
    const dialogs = el.shadowRoot?.querySelectorAll('[role="dialog"], [role="alertdialog"]');
    if (!dialogs) return false;
    return Array.from(dialogs).some((node) => !node.closest("[hidden]"));
  };
  if (isOpen(extHostId)) return "extension";
  if (isOpen(pageHostId)) return "page";
  return null;
}

function hasExtensionWidget(key: string): boolean {
  return Reflect.has(window, Symbol.for(key));
}

function openExtensionWidget(key: string, config: ExtensionOpenConfig): void {
  (Reflect.get(window, Symbol.for(key)) as { open(config: ExtensionOpenConfig): void }).open(config);
}
