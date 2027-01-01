import {
  BUSY_ATTRIBUTE,
  dataUrlToBlob,
  EXTENSION_GLOBAL,
  OPEN_ATTRIBUTE,
  TELLFIX_EXTENSION_HOST_ID,
  TELLFIX_HOST_ID,
  type ExtensionOpenConfig,
  type StartMode,
} from "@tellfix/widget/extension-bridge";
import { EXTENSION_LOG, type ExtensionLog } from "@tellfix/widget/extension-log";
import { ApiError, type Account, type Api, type ProjectSummary } from "./api.ts";
import type { ExtensionApi, InjectionTarget, MessageSender, Tab } from "./browser-api.ts";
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
  /** Site origins the person switched "Auto-capture logs" on for. Cleared on
   *  sign-out. */
  autoCaptureOrigins?: string[];
  /** The dashboard's origin, as the last sign-in's approval page gave it. */
  dashboard?: string;
}

/** Kept until the browser closes: a sign-in in progress, and the tabs the
 *  widget was opened on. */
interface Session {
  login?: PendingLogin;
  loginError?: string;
  projectsError?: string;
  /** By tab id (as a string): why the last keyboard shortcut failed on that
   *  tab, until the popup reads it or open() succeeds. Only good while the
   *  tab's "!" is on: the browser takes that off when the tab navigates. */
  commandErrors?: Record<string, string>;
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
  /** Email of the signed-in account when the widget was opened, so a handshake
   *  preserved across a 401 sign-out can only be resumed by the same account. */
  accountEmail?: string;
}

interface BackgroundDeps {
  ext: ExtensionApi;
  api: Api;
  /** The token's name in the dashboard, e.g. "Tellfix for Safari". */
  clientName: string;
  /** The Tellfix dashboard, for zero-project onboarding, until a sign-in
   *  says where it is (a self-hosted API and dashboard can differ). */
  dashboardUrl?: string;
  /** Whether the browser's match patterns can name a port. Only Chrome's can:
   *  in Firefox and Safari one with a port matches no page. */
  portPatterns?: boolean;
  /** How long to wait on a page to run something (whether it has its own
   *  widget, say): a busy or still-loading page must not hold the popup up. */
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

/** Maximum tiles grouped under one full-page capture rate-limit event. */
export const MAX_FULL_PAGE_TILES = 12;

export const BUSY_MESSAGE = "A report is already in progress on this page. Finish or discard it first.";

export const SIGNED_OUT_MESSAGE = "You're signed out of Tellfix. Click the Tellfix button to sign in again.";

/** Tellfix refused the token, and this browser was signed out for it. */
class SignedOutError extends Error {
  constructor(cause: unknown) {
    super(SIGNED_OUT_MESSAGE, { cause });
    this.name = "SignedOutError";
  }
}

export function createBackground({
  ext,
  api,
  clientName,
  dashboardUrl = "https://app.tellfix.app",
  portPatterns = true,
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
  const current = async (): Promise<Session> =>
    (await session.get(["login", "loginError", "projectsError", "commandErrors", "opened"])) as Session;

  /** The login this background is polling for, so a second wait for the
   *  same one (a resume racing a sign-in) doesn't start. */
  let polling: string | null = null;
  /** When each tab's recent screenshots were taken. */
  const captures = new Map<number, number[]>();
  /** Active full-page capture session per tab so all tiles share one rate-limit event. */
  const fullPageCaptures = new Map<number, { captureId: string; tiles: number; startedAt: number }>();

  /** Drops `login` from the session, unless a newer sign-in took its place. */
  async function forget(login: PendingLogin): Promise<void> {
    if ((await current()).login?.deviceCode === login.deviceCode) await session.remove(["login"]);
  }

  const messageOf = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

  /** The badge on the toolbar button, for one tab. */
  const badge = (tabId: number, text: string) => ext.action.setBadgeText({ tabId, text }).catch(() => undefined);

  async function setCommandError(tabId: number, message: string): Promise<void> {
    const { commandErrors = {} } = await current();
    await session.set({ commandErrors: { ...commandErrors, [String(tabId)]: message } });
  }

  async function clearCommandError(tabId: number): Promise<void> {
    const { commandErrors } = await current();
    const key = String(tabId);
    if (!commandErrors || !(key in commandErrors)) return;
    const next = { ...commandErrors };
    delete next[key];
    if (Object.keys(next).length === 0) await session.remove(["commandErrors"]);
    else await session.set({ commandErrors: next });
  }

  /** `answer`, or undefined when the page doesn't give it in time or can't. */
  async function inTime<T>(answer: Promise<T>): Promise<T | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), probeTimeoutMs);
    });
    try {
      return await Promise.race([answer.catch(() => undefined), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  // Auto-capture logs: per site, a script the browser runs in its pages as
  // they start to load (early-collector.ts), which keeps the page's errors
  // and requests for the widget to find.

  /** Run something in every open tab of a site the extension has access to. */
  async function inTabsOf(origin: string, injection: { files: string[] } | { func: (key: string) => void }) {
    const run = "func" in injection ? { ...injection, args: [EXTENSION_LOG] } : injection;
    const tabs = (await ext.tabs.query({})).filter((tab) => originOf(tab.url) === origin);
    await Promise.all(
      tabs.map(({ id: tabId }) => {
        if (tabId === undefined) return undefined;
        const at: InjectionTarget = { target: { tabId }, world: "MAIN", injectImmediately: true, ...run };
        return inTime(ext.scripting.executeScript(at));
      }),
    );
  }

  async function isRegistered(origin: string): Promise<boolean> {
    const id = collectorScriptId(origin);
    return (await ext.scripting.getRegisteredContentScripts()).some((script) => script.id === id);
  }

  const mayRunOn = (origin: string) => ext.permissions.contains({ origins: [originPattern(origin)] });

  async function registerCollector(origin: string): Promise<void> {
    if (await isRegistered(origin)) return;
    await ext.scripting.registerContentScripts([
      {
        id: collectorScriptId(origin),
        matches: [originPattern(origin)],
        js: ["early-collector.js"],
        runAt: "document_start",
        world: "MAIN",
        persistAcrossSessions: true,
      },
    ]);
  }

  /** Register the collectors the browser dropped: an update of the extension
   *  clears them all, and leaves the sites' permissions. Done once each time
   *  the background starts. */
  let restoring: Promise<void> | undefined;
  function restoreAutoCapture(): Promise<void> {
    restoring ??= (async () => {
      const { autoCaptureOrigins = [] } = await saved();
      const restore = async (origin: string) => {
        if (await mayRunOn(origin)) await registerCollector(origin);
      };
      // One that fails shows as off in the popup, to switch on again.
      for (const origin of autoCaptureOrigins) await restore(origin).catch(() => undefined);
    })();
    return restoring;
  }

  /** The sites it is switched on for, once their collectors are back. */
  async function autoCaptureOrigins(): Promise<string[]> {
    await restoreAutoCapture();
    return (await saved()).autoCaptureOrigins ?? [];
  }

  /** Whether it is on for `origin`; null where it can't be offered. */
  async function autoCaptureFor(origin: string): Promise<boolean | null> {
    if (!portPatterns && new URL(origin).port) return null;
    if (!(await autoCaptureOrigins()).includes(origin)) return false;
    if (!(await isRegistered(origin))) return false;
    return mayRunOn(origin);
  }

  /** Stop it on `origins`, in the pages already open too, and give back the
   *  access to them: last, since stopping the pages takes it. */
  async function stopAutoCapture(origins: string[]): Promise<void> {
    const wanted = origins.map(collectorScriptId);
    // Asking to unregister one that isn't there would leave the rest in place.
    const ids = (await ext.scripting.getRegisteredContentScripts())
      .map(({ id }) => id)
      .filter((id) => wanted.includes(id));
    if (ids.length > 0) await ext.scripting.unregisterContentScripts({ ids });
    for (const origin of origins) {
      await inTabsOf(origin, { func: stopExtensionLog });
      // Refused for the Tellfix server's own origin, which the extension keeps.
      await ext.permissions.remove({ origins: [originPattern(origin)] }).catch(() => false);
    }
  }

  async function signOutLocally(options?: { keepOpened?: boolean }): Promise<void> {
    // Whatever the browser makes of it, the token below still has to go.
    await autoCaptureOrigins()
      .then(stopAutoCapture)
      .catch(() => undefined);
    await local.remove(["token", "account", "projects", "destinations", "autoCaptureOrigins"]);
    await session.remove(["projectsError", "commandErrors"]);
    // One opened before the account had loaded names nobody, so whoever signs
    // in next could resume it: it goes too.
    if (options?.keepOpened) await keepOpenedWhere((entry) => Boolean(entry.accountEmail));
    else await session.remove(["opened"]);
  }

  /** Drops the tab handshakes that don't pass `keep`. */
  async function keepOpenedWhere(keep: (entry: OpenedTab) => boolean): Promise<void> {
    const { opened } = await current();
    if (!opened) return;
    const all = Object.entries(opened);
    const kept = all.filter(([, entry]) => keep(entry));
    if (kept.length === all.length) return;
    if (kept.length === 0) await session.remove(["opened"]);
    else await session.set({ opened: Object.fromEntries(kept) });
  }

  /** Drops preserved tab handshakes that belong to a different account. */
  const pruneOpenedFor = (email: string) =>
    keepOpenedWhere((entry) => !entry.accountEmail || entry.accountEmail === email);

  /** The signed-in token, or an error that says to sign in. */
  async function token(): Promise<string> {
    const { token: t } = await saved();
    if (!t) throw new Error(SIGNED_OUT_MESSAGE);
    return t;
  }

  /** Whether `t` is still the token signed in with. A request can outlive its
   *  session: what it answers must not land in the next one. */
  const isCurrent = async (t: string) => (await saved()).token === t;

  /** Calls the API with `t`, signing out here when Tellfix says the token is
   *  no good (revoked in the dashboard, or unused for 90 days). */
  async function callWith<T>(t: string, call: (t: string) => Promise<T>): Promise<T> {
    try {
      return await call(t);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401 && (await isCurrent(t))) {
        await signOutLocally({ keepOpened: true });
        throw new SignedOutError(err);
      }
      throw err;
    }
  }

  async function refreshProjects(): Promise<ProjectSummary[]> {
    const t = await token();
    try {
      const projects = await callWith(t, (used) => api.projects(used));
      if (await isCurrent(t)) {
        await local.set({ projects });
        await session.remove(["projectsError", "loginError"]);
      }
      return projects;
    } catch (err) {
      const { token: still, projects } = await saved();
      if (still === t && projects === undefined) {
        // Only what went wrong last is worth saying.
        await session.remove(["loginError"]);
        await session.set({ projectsError: messageOf(err, "Couldn't load your Tellfix projects. Try again.") });
      }
      throw err;
    }
  }

  /** Loads what a signed-in popup needs and doesn't have: who the token
   *  belongs to, then their projects. A failure keeps the token (signed in)
   *  and says what went wrong; the next popup tries again. */
  async function loadMissing(): Promise<void> {
    const { token: t, account, projects } = await saved();
    if (!t) return;
    try {
      if (!account) {
        const loaded = await callWith(t, (used) => api.account(used));
        if (!(await isCurrent(t))) return;
        await local.set({ account: loaded });
        await pruneOpenedFor(loaded.email);
        await session.remove(["loginError"]);
      }
    } catch (err) {
      await session.remove(["projectsError"]);
      if (err instanceof SignedOutError || (await isCurrent(t)))
        await session.set({ loginError: messageOf(err, "Couldn't load your Tellfix projects. Try again.") });
      return;
    }
    if (projects !== undefined) return;
    try {
      await refreshProjects();
    } catch (err) {
      // Any other failure is in projectsError.
      if (err instanceof SignedOutError) await session.set({ loginError: err.message });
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
        onPolled: async (next) => {
          // Cancelled during the poll: writing it would bring the sign-in back.
          if ((await current()).login?.deviceCode === login.deviceCode) await session.set({ login: next });
        },
      });
      if (outcome.kind === "cancelled") return;
      await forget(login);
      if (outcome.kind === "token") {
        // Kept before anything else can fail: a token made and then dropped
        // would sit unused under API tokens.
        await local.set({ token: outcome.token, ...dashboardOf(login.verificationUrl) });
        // Whoever was signed in before, this token may be someone else's.
        await local.remove(["account", "projects"]);
        await loadMissing();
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

  async function status(tabId: number, load = true): Promise<Status> {
    // The popup is open, and says what a shortcut's "!" was about. With the
    // "!" gone the tab has navigated since, and the error was the last page's.
    const marked = await ext.action.getBadgeText({ tabId }).then(
      (text) => text !== "",
      () => true,
    );
    void badge(tabId, "");
    if (load) await loadMissing();
    const [
      { token: t, account, projects, destinations = {}, dashboard },
      { login, loginError, projectsError, commandErrors },
    ] = await Promise.all([saved(), current()]);
    const commandError = (marked && commandErrors?.[String(tabId)]) || null;
    await clearCommandError(tabId);
    const { url, origin } = await tabOrigin(tabId).catch(() => ({ url: undefined, origin: null }));
    const page = reportable(url);
    const probed = page.ok ? await probePageWidget(tabId) : { hasPageWidget: false, openTarget: null };
    return {
      account: t ? (account ?? { email: "", name: null }) : null,
      login: login ? { userCode: login.userCode, verificationUrl: login.verificationUrl } : null,
      loginError: loginError ?? null,
      projects: projects ?? [],
      projectsLoaded: Boolean(t && projects !== undefined),
      projectsError: t && projects === undefined ? (projectsError ?? null) : null,
      commandError,
      projectId: t ? ((await projectFor(origin))?.id ?? null) : null,
      page: page.ok ? { ok: true, origin } : page,
      hasPageWidget: probed.hasPageWidget,
      openTarget: probed.openTarget,
      destination: t && origin ? (destinations[origin] ?? null) : null,
      autoCapture: t && page.ok && origin ? await autoCaptureFor(origin) : null,
      dashboardUrl: dashboard ?? dashboardUrl,
    };
  }

  /** Whether the tab has its own Tellfix widget, and which widget (if any) is
   *  currently open on the tab; defaults to false/null when the page can't be
   *  scripted or doesn't answer in time. */
  async function probePageWidget(tabId: number): Promise<{ hasPageWidget: boolean; openTarget: OpenTarget | null }> {
    const probed = await inTime(
      Promise.all([
        ext.scripting
          .executeScript({ target: { tabId }, world: "MAIN", func: hasPageWidget, args: [TELLFIX_HOST_ID] })
          .then(([result]) => result?.result === true)
          .catch(() => false),
        ext.scripting
          .executeScript({
            target: { tabId },
            world: "MAIN",
            func: openWidgetTarget,
            args: [TELLFIX_HOST_ID, TELLFIX_EXTENSION_HOST_ID, OPEN_ATTRIBUTE],
          })
          .then(([result]) => (result?.result === "page" || result?.result === "extension" ? result.result : null))
          .catch(() => null),
      ]),
    );
    return probed ? { hasPageWidget: probed[0], openTarget: probed[1] } : { hasPageWidget: false, openTarget: null };
  }

  async function signIn(): Promise<void> {
    const login = await startLogin(api, clientName, now());
    await session.set({ login });
    await session.remove(["loginError", "projectsError"]);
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
    const others = (await autoCaptureOrigins()).filter((other) => other !== origin);
    if (enabled) {
      // The popup asked for it: browsers only ask in a click of the person's.
      if (!(await mayRunOn(origin))) throw new Error("Permission to capture logs on this site was not granted.");
      await registerCollector(origin);
      await local.set({ autoCaptureOrigins: [...others, origin] });
      // The pages already open start now, not at their next load.
      await inTabsOf(origin, { files: ["early-collector.js"] });
    } else {
      await stopAutoCapture([origin]);
      await local.set({ autoCaptureOrigins: others });
    }
    return { enabled };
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
          args: [EXTENSION_GLOBAL, TELLFIX_HOST_ID, TELLFIX_EXTENSION_HOST_ID, BUSY_ATTRIBUTE, ...(mode ? [mode] : [])],
        }),
      );
      if (own?.result === "busy") throw new Error(BUSY_MESSAGE);
      if (own?.result === true) {
        await clearCommandError(tabId);
        return { opened: "page" };
      }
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
    const { opened = {} } = await current();
    // Before anything changes: a recording on the page ends when its widget
    // closes, and so does ours when it is mounted afresh for another project.
    const sameProject = opened[String(tabId)]?.projectId === project.id;
    const [busy] = await inject(() =>
      ext.scripting.executeScript({
        target,
        world: "MAIN",
        func: anyWidgetBusy,
        args: [BUSY_ATTRIBUTE, TELLFIX_HOST_ID, ...(sameProject ? [] : [TELLFIX_EXTENSION_HOST_ID])],
      }),
    );
    if (busy?.result === true) throw new Error(BUSY_MESSAGE);
    // Remembered before the widget arrives, so its first request finds it.
    const key = crypto.randomUUID();
    const { account } = await saved();
    await session.set({
      opened: {
        ...opened,
        [String(tabId)]: { projectId: project.id, key, ...(account?.email && { accountEmail: account.email }) },
      },
    });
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
    await clearCommandError(tabId);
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
    try {
      const { origin } = await tabOrigin(tabId);
      const { destinations = {} } = await saved();
      // As the popup: where the person chose to report on this site, else the
      // widget that is open, else the page's own when it has one.
      const chosen = origin ? destinations[origin] : undefined;
      const wanted = chosen ?? (await probePageWidget(tabId)).openTarget;
      const target = wanted === "extension" ? "extension" : undefined;
      await open(tabId, target, mode);
      await badge(tabId, "");
    } catch (err) {
      // Signed out, no project yet, a page that can't be reported on: a key
      // press has nowhere to say so, so save it for the popup to surface.
      await setCommandError(tabId, messageOf(err, "Couldn't open Tellfix. Try again."));
      await badge(tabId, "!");
    }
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
    if (opened.accountEmail) {
      const { account } = await saved();
      if (account?.email !== opened.accountEmail) {
        if (account?.email) await pruneOpenedFor(account.email);
        throw new Error("Click the Tellfix button to report on this page.");
      }
    }
    return { tab: { ...tab, id: tab.id }, projectId: opened.projectId };
  }

  async function capture(
    sender: MessageSender,
    key: string,
    options?: { captureId?: string; tileIndex?: number },
  ): Promise<{ dataUrl: string }> {
    await token();
    const { tab } = await openedOn(sender, key);
    if (!tab.active) throw new Error("Switch back to the tab to take its screenshot.");
    // A rejected source tells the widget to render the viewport from the DOM.
    if (!ext.tabs.captureVisibleTab) throw new Error("Tab screenshots are unavailable in this browser.");
    // The browser photographs whichever tab is on screen, so check that it is
    // still this one, before the picture and again after it.
    const onScreen = async () => {
      const currentTab = await ext.tabs.get(tab.id);
      if (!currentTab.active || currentTab.windowId !== tab.windowId)
        throw new Error("Switch back to the tab to take its screenshot.");
    };
    const at = now();
    const captureId = options?.captureId;
    const tileIndex = options?.tileIndex;
    const activeSession = captureId ? fullPageCaptures.get(tab.id) : undefined;
    const continuingSession =
      Boolean(captureId) &&
      tileIndex !== undefined &&
      tileIndex > 0 &&
      activeSession !== undefined &&
      activeSession.captureId === captureId &&
      activeSession.tiles < MAX_FULL_PAGE_TILES &&
      at - activeSession.startedAt < 60_000;

    if (continuingSession && activeSession) {
      activeSession.tiles += 1;
    } else {
      const recent = (captures.get(tab.id) ?? []).filter((t) => at - t < 60_000);
      if (recent.length >= CAPTURES_PER_MINUTE)
        throw new Error("That's a lot of screenshots: wait a minute and try again.");
      captures.set(tab.id, [...recent, at]);
      if (captureId && (tileIndex === undefined || tileIndex === 0)) {
        fullPageCaptures.set(tab.id, { captureId, tiles: 1, startedAt: at });
      }
    }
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

  async function report(sender: MessageSender, key: string, wire: WireReport): Promise<{ id: string; url?: string }> {
    const t = await token();
    const { projectId } = await openedOn(sender, key);
    const { projects = [] } = await saved();
    const project = projects.find((p) => p.id === projectId);
    if (!project) throw new Error("That project is no longer in your list. Click the Tellfix button to choose again.");
    try {
      return await callWith(t, (used) => api.sendReport(used, reportForm(project.key, wire)));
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
        if (m.type === "capture") return capture(sender, m.key, { captureId: m.captureId, tileIndex: m.tileIndex });
        if (m.type === "report") return report(sender, m.key, m.report);
        throw new Error("Not a message a page may send");
      }
      switch (m.type) {
        case "status":
          return status(m.tabId, m.load);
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

    /** A keyboard shortcut, from `commands.onCommand`. */
    handleCommand,

    restoreAutoCapture,

    /** Pick up a sign-in that was waiting when the background last stopped. */
    async resume(): Promise<void> {
      const { login } = await current();
      if (login) await finishLogin(login);
    },
  };
}

/** The match pattern for every page of `origin`. */
export function originPattern(origin: string): string {
  return `${origin}/*`;
}

/** The id a site's collector script is registered under. */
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
  for (const { name, data } of wire.attachments ?? []) form.append("attachments", dataUrlToBlob(data), name);
  return form;
}

// Run in the page's own world by scripting.executeScript, which sends each as
// source text: they can use nothing from this file, only their arguments.

/** Checks whether the page has its own mounted Tellfix widget without
 *  opening it. The extension widget uses `#tellfix-extension-widget`, so
 *  checking `window.Tellfix.open` and `#tellfix-widget` stays accurate even
 *  after the extension widget has been injected on the same tab. */
export function hasPageWidget(hostId: string): boolean {
  const own = (window as unknown as { Tellfix?: { open?: () => void } }).Tellfix;
  if (typeof own?.open !== "function") return false;
  return Boolean(document.getElementById(hostId));
}

/** Opens the page's own Tellfix widget when it is mounted on the page (a
 *  snippet missing its settings publishes window.Tellfix but mounts nothing),
 *  closing the extension's first so the two never overlap. "busy" when that
 *  would lose something, with both left as they are. */
export function pageWidgetOpened(
  key: string,
  hostId: string,
  extHostId: string,
  busyAttribute: string,
  mode?: StartMode,
): boolean | "busy" {
  const own = (window as unknown as { Tellfix?: { open?: () => void; start?: (m: StartMode) => void } }).Tellfix;
  if (typeof own?.open !== "function") return false;
  if (!document.getElementById(hostId)) return false;
  if (document.getElementById(extHostId)?.hasAttribute(busyAttribute)) return "busy";
  const ext = Reflect.get(window, Symbol.for(key)) as { close?: () => void } | undefined;
  if (typeof ext?.close === "function") {
    try {
      ext.close();
    } catch {
      // Never block opening the site's widget if closing the extension panel fails.
    }
  }
  if (mode && typeof own.start === "function") own.start(mode);
  else own.open();
  return true;
}

/** Which widget has its panel open on the page: the extension's or its own. */
export function openWidgetTarget(pageHostId: string, extHostId: string, openAttribute: string): OpenTarget | null {
  const isOpen = (id: string) => document.getElementById(id)?.hasAttribute(openAttribute) === true;
  if (isOpen(extHostId)) return "extension";
  return isOpen(pageHostId) ? "page" : null;
}

/** Whether any of these widgets would lose something if it closed now. */
export function anyWidgetBusy(busyAttribute: string, ...hostIds: string[]): boolean {
  return hostIds.some((id) => document.getElementById(id)?.hasAttribute(busyAttribute) === true);
}

/** Stops the page's log (`startExtensionLog`) and drops what it kept. */
function stopExtensionLog(key: string): void {
  (Reflect.get(window, Symbol.for(key)) as ExtensionLog | undefined)?.stop();
}

function hasExtensionWidget(key: string): boolean {
  return Reflect.has(window, Symbol.for(key));
}

function openExtensionWidget(key: string, config: ExtensionOpenConfig): void {
  (Reflect.get(window, Symbol.for(key)) as { open(config: ExtensionOpenConfig): void }).open(config);
}
