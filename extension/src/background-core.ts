import {
  dataUrlToBlob,
  EXTENSION_GLOBAL,
  type ExtensionOpenConfig,
  type StartMode,
} from "@tellfix/widget/extension-bridge";
import { ApiError, type Account, type Api, type ProjectSummary } from "./api.ts";
import type { ExtensionApi, MessageSender, Tab } from "./browser-api.ts";
import { startLogin, waitForApproval, type PendingLogin } from "./login.ts";
import { COMMAND_MODES, type ExtensionCommand } from "./manifest.ts";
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
  /** Site origins opted into automatic pre-click console/network log capture.
   *  Cleared on sign-out. */
  autoCaptureOrigins?: string[];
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
    (await local.get([
      "token",
      "account",
      "projects",
      "memory",
      "destinations",
      "autoCaptureOrigins",
      "dashboard",
    ])) as Saved;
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

  async function clearAllAutoCapture(): Promise<void> {
    const { autoCaptureOrigins = [] } = await saved();
    if (autoCaptureOrigins.length === 0) return;
    const ids = autoCaptureOrigins.map(collectorScriptId);
    const origins = autoCaptureOrigins.map(originPattern);
    await ext.scripting.unregisterContentScripts({ ids }).catch(() => undefined);
    await ext.permissions.remove({ origins }).catch(() => false);
  }

  async function signOutLocally(): Promise<void> {
    await clearAllAutoCapture();
    await local.remove(["token", "account", "projects", "destinations", "autoCaptureOrigins"]);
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
    const embedded = page.ok && (await probePageWidget(tabId));
    const { destinations = {}, autoCaptureOrigins = [], dashboard } = await saved();
    const optedIn =
      Boolean(t) &&
      origin !== null &&
      autoCaptureOrigins.includes(origin) &&
      (await ext.permissions.contains({ origins: [originPattern(origin)] }).catch(() => false));
    return {
      account: t ? (account ?? { email: "", name: null }) : null,
      login: login ? { userCode: login.userCode, verificationUrl: login.verificationUrl } : null,
      loginError: loginError ?? null,
      projects,
      projectId: t ? ((await projectFor(origin))?.id ?? null) : null,
      page: page.ok ? { ok: true, origin } : page,
      hasPageWidget: embedded,
      destination: t && origin ? (destinations[origin] ?? null) : null,
      autoCapture: optedIn,
      dashboardUrl: dashboard ?? dashboardUrl,
    };
  }

  /** Whether the tab has its own Tellfix widget; false when the page can't
   *  be scripted or doesn't answer in time. */
  async function probePageWidget(tabId: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), probeTimeoutMs);
    });
    const probe = ext.scripting
      .executeScript({ target: { tabId }, world: "MAIN", func: hasPageWidget, args: [EXTENSION_GLOBAL] })
      .then(([probed]) => probed?.result === true)
      .catch(() => false);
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

  async function setLogCapture(tabId: number, enabled: boolean): Promise<{ enabled: boolean }> {
    await token();
    const { url, origin } = await tabOrigin(tabId);
    const page = reportable(url);
    if (!page.ok) throw new Error(page.reason);
    if (!origin) throw new Error("Automatic log capture only works on http and https sites.");
    const pattern = originPattern(origin);
    const id = collectorScriptId(origin);
    const { autoCaptureOrigins = [] } = await saved();

    if (enabled) {
      const hasPerm = await ext.permissions.contains({ origins: [pattern] });
      if (!hasPerm) {
        const granted = await ext.permissions.request({ origins: [pattern] });
        if (!granted) throw new Error("Permission to capture logs on this site was not granted.");
      }
      await ext.scripting.unregisterContentScripts({ ids: [id] }).catch(() => undefined);
      await ext.scripting.registerContentScripts([
        {
          id,
          matches: [pattern],
          js: ["early-collector.js"],
          runAt: "document_start",
          world: "MAIN",
          persistAcrossSessions: true,
        },
      ]);
      const next = autoCaptureOrigins.includes(origin) ? autoCaptureOrigins : [...autoCaptureOrigins, origin];
      await local.set({ autoCaptureOrigins: next });
      return { enabled: true };
    }

    await ext.scripting.unregisterContentScripts({ ids: [id] }).catch(() => undefined);
    await ext.permissions.remove({ origins: [pattern] }).catch(() => false);
    const next = autoCaptureOrigins.filter((item) => item !== origin);
    await local.set({ autoCaptureOrigins: next });
    return { enabled: false };
  }

  /** Put the widget on the tab and open it; or, when requested (or when no
   *  target is specified and the page has its own widget), open the page's
   *  Tellfix widget instead. */
  async function open(tabId: number, destination?: OpenTarget, mode?: StartMode): Promise<{ opened: OpenTarget }> {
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
          args: mode ? [EXTENSION_GLOBAL, mode] : [EXTENSION_GLOBAL],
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
      const config: ExtensionOpenConfig = {
        projectId: project.id,
        projectName: project.name,
        key,
        ...(mode && { mode }),
      };
      await ext.scripting.executeScript({
        target,
        world: "MAIN",
        func: openExtensionWidget,
        args: [EXTENSION_GLOBAL, config],
      });
    });
    return { opened: "extension" };
  }

  async function handleCommand(command: string, tab?: Tab): Promise<void> {
    if (!(command in COMMAND_MODES)) return;
    const mode = COMMAND_MODES[command as ExtensionCommand];
    let tabId = tab?.id;
    if (tabId === undefined) {
      const [active] = await ext.tabs.query({ active: true, currentWindow: true });
      tabId = active?.id;
    }
    if (tabId === undefined) return;
    await open(tabId, undefined, mode);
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
        case "set-log-capture":
          return setLogCapture(m.tabId, m.enabled);
        case "open":
          return open(m.tabId, m.target, m.mode);
        default:
          throw new Error("Unknown message");
      }
    },

    /** Handle a global keyboard shortcut from `commands.onCommand`. */
    handleCommand,

    /** Pick up a sign-in that was waiting when the background last stopped. */
    async resume(): Promise<void> {
      const { login } = await current();
      if (login) await finishLogin(login);
    },
  };
}

/** Match pattern for an origin's optional host permission and content script. */
export function originPattern(origin: string): string {
  return `${origin}/*`;
}

/** Deterministic, URL-safe content script id for an opted-in origin. */
export function collectorScriptId(origin: string): string {
  const encoded = btoa(origin).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  return `tellfix-early-${encoded}`;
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

/** Checks whether the page has its own mounted Tellfix widget (that isn't
 *  ours) without opening it. */
function hasPageWidget(key: string): boolean {
  const own = (window as unknown as { Tellfix?: { open?: () => void } }).Tellfix;
  if (Reflect.has(window, Symbol.for(key)) || typeof own?.open !== "function") return false;
  return Boolean(document.getElementById("tellfix-widget"));
}

/** Opens the page's own Tellfix widget, when it has one that isn't ours and
 *  that is on the page (a snippet missing its settings publishes
 *  window.Tellfix but mounts nothing), and says whether it did. */
function pageWidgetOpened(key: string, mode?: StartMode): boolean {
  const own = (window as unknown as { Tellfix?: { open?: () => void; start?: (m: StartMode) => void } }).Tellfix;
  if (Reflect.has(window, Symbol.for(key)) || typeof own?.open !== "function") return false;
  if (!document.getElementById("tellfix-widget")) return false;
  if (mode && typeof own.start === "function") own.start(mode);
  else own.open();
  return true;
}

function hasExtensionWidget(key: string): boolean {
  return Reflect.has(window, Symbol.for(key));
}

function openExtensionWidget(key: string, config: ExtensionOpenConfig): void {
  (Reflect.get(window, Symbol.for(key)) as { open(config: ExtensionOpenConfig): void }).open(config);
}
