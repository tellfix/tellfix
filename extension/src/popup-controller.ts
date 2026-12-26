import type { StartMode } from "@tellfix/widget/extension-bridge";
import type { OpenTarget, PopupMessage, Status } from "./messages.ts";
import { drawPopup, showPopupError, type PendingAction, type PopupActions } from "./popup-view.ts";

// The popup's state and action runner: tracks pending async requests, disables
// controls while they run, remembers the user's destination pick, and surfaces
// inline status feedback. Written against callbacks so tests can drive it
// without a browser; popup.ts wires it to the real WebExtension APIs.

export interface PopupControllerDeps {
  root: HTMLElement;
  tabId: number;
  send: <T>(message: PopupMessage) => Promise<T>;
  openTab: (url: string) => Promise<unknown>;
  /** Asks for access to the site at `origin`, to keep its logs from before
   *  the click. Only works directly in a click. */
  requestPermission?: (origin: string) => Promise<boolean>;
  close: () => void;
  /** Asks for access to the Tellfix server before a sign-in, where the
   *  browser doesn't give it on install (Safari). False when refused. */
  requestAccess?: () => Promise<boolean>;
  /** Delay before closing the popup after opening a widget, so status text can
   *  render first. */
  closeDelayMs?: number;
  pollIntervalMs?: number;
}

export function createPopupController({
  root,
  tabId,
  send,
  openTab,
  requestPermission,
  close,
  requestAccess,
  closeDelayMs = 150,
  pollIntervalMs = 1500,
}: PopupControllerDeps) {
  let status: Status | null = null;
  let error: string | null = null;
  let errorSeq = 0;
  let commandError: string | null = null;
  let pending: PendingAction | null = null;
  let notice: string | null = null;
  let destination: OpenTarget | undefined;
  let lastSnapshot: string | null = null;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Counts status requests, so an answer to an older one that arrives late
   *  can't draw over a newer one. */
  let asked = 0;

  function render(): void {
    if (!status) {
      if (lastSnapshot === "loading") return;
      lastSnapshot = "loading";
      drawPopup(root, null);
      return;
    }
    const current = status;
    const snapshot = JSON.stringify({ status: current, error, errorSeq, commandError, pending, notice, destination });
    if (snapshot === lastSnapshot) return;
    lastSnapshot = snapshot;

    const actions: PopupActions = {
      signIn: () =>
        void run(
          "sign-in",
          async () => {
            // First, with nothing awaited before it: the browser only asks in a click.
            if (requestAccess && !(await requestAccess()))
              throw new Error(`Allow Tellfix to reach ${new URL(current.dashboardUrl).host}, then sign in again.`);
            return send({ type: "sign-in" });
          },
          () => "Sign-in started",
        ),
      reopenLogin: () => {
        const url = current.login?.verificationUrl;
        if (!url) return;
        void run(
          "reopen-login",
          () => openTab(url),
          () => "Approval tab opened",
          { reload: false },
        );
      },
      cancelSignIn: () =>
        void run(
          "cancel-sign-in",
          () => send({ type: "cancel-sign-in" }),
          () => "Sign-in cancelled",
        ),
      signOut: () =>
        void run(
          "sign-out",
          async () => {
            destination = undefined;
            return send({ type: "sign-out" });
          },
          () => "Signed out",
        ),
      refreshProjects: () =>
        void run(
          "refresh-projects",
          () => send({ type: "refresh-projects" }),
          () => "Projects updated",
        ),
      chooseProject: (projectId) => {
        if (!projectId) return;
        void run(
          "choose-project",
          () => send({ type: "choose-project", tabId, projectId }),
          () => "Project saved",
        );
      },
      chooseDestination: (next) => {
        if (pending !== null) return;
        destination = next;
        error = null;
        commandError = null;
        render();
        root.querySelector<HTMLInputElement>(`input[name="destination"][value="${next}"]`)?.focus();
        // Kept for this site, so the next popup starts on the same choice.
        send({ type: "choose-destination", tabId, target: next }).catch((err: unknown) => {
          // The screen with "Try again" has replaced this one: leave it.
          if (!status) return;
          error = err instanceof Error ? err.message : "Couldn't save that choice";
          errorSeq += 1;
          render();
        });
      },
      openDashboard: () =>
        void run(
          "open-dashboard",
          () => openTab(current.dashboardUrl),
          () => "Dashboard opened",
          { reload: false },
        ),
      toggleAutoCapture: (enabled) => {
        const origin = current.page.ok ? current.page.origin : null;
        // First, with nothing awaited before it: the browser only asks in a click.
        const permissionPromise = enabled && origin && requestPermission ? requestPermission(origin) : null;
        void run(
          "toggle-auto-capture",
          async () => {
            if (permissionPromise) {
              const granted = await permissionPromise;
              if (!granted) throw new Error("Permission to capture logs on this site was not granted.");
            }
            return send<{ enabled: boolean }>({ type: "set-log-capture", tabId, enabled });
          },
          (result) => (result.enabled ? "Log capture on" : "Log capture off"),
        );
      },
      open: (target, mode?: StartMode) => {
        const pendingAction: PendingAction =
          mode === "screenshot" ? "open-screenshot" : mode === "record" ? "open-record" : "open";
        void run(
          pendingAction,
          () => send<{ opened: OpenTarget }>({ type: "open", tabId, target, ...(mode && { mode }) }),
          (result) => {
            if (result.opened === "page") return "Opened site widget";
            if (mode === "screenshot") return "Screenshot started";
            if (mode === "record") return "Recording started";
            return "Widget opened";
          },
          { reload: false, closeAfter: true },
        );
      },
      dismissCommandError: () => {
        if (commandError === null) return;
        commandError = null;
        render();
      },
    };
    drawPopup(root, current, actions, { error, commandError, pending, notice, destination, errorSeq });
  }

  function schedulePoll(): void {
    clearTimeout(waiting);
    if (status?.login && pending === null) {
      waiting = setTimeout(() => {
        // A notice is about the last action; by the next check it is stale.
        notice = null;
        void refresh();
      }, pollIntervalMs);
    }
  }

  async function refresh(load?: false): Promise<void> {
    clearTimeout(waiting);
    if (!status) render();
    const ask = ++asked;
    let next: Status;
    try {
      next = await send<Status>({ type: "status", tabId, ...(load === false && { load }) });
    } catch (err) {
      if (ask !== asked) return;
      lastSnapshot = null;
      // After an action (including sign-out) the previous account and controls may be stale.
      status = null;
      commandError = null;
      notice = null;
      showPopupError(
        root,
        err instanceof Error ? err.message : "The Tellfix extension didn't answer.",
        () => void refresh(),
      );
      return;
    }
    if (ask !== asked) return;
    status = next;
    if (next.commandError) commandError = next.commandError;
    if (!status.hasPageWidget || !status.page.ok) {
      destination = undefined;
    }
    render();
    schedulePoll();
  }

  async function run<T>(
    action: PendingAction,
    work: () => Promise<T>,
    doneNotice: (result: T) => string,
    options: { reload?: boolean; closeAfter?: boolean } = {},
  ): Promise<void> {
    if (pending !== null) return;
    const { reload = true, closeAfter = false } = options;
    clearTimeout(waiting);
    // A status request still out from before this action is stale now.
    asked++;
    pending = action;
    error = null;
    commandError = null;
    notice = null;
    render();
    try {
      const result = await work();
      pending = null;
      notice = doneNotice(result);
      if (reload) {
        await refresh();
      } else {
        render();
        schedulePoll();
      }
      if (closeAfter) {
        clearTimeout(closeTimer);
        if (closeDelayMs <= 0) close();
        else closeTimer = setTimeout(close, closeDelayMs);
      }
    } catch (err) {
      pending = null;
      notice = null;
      error = err instanceof Error ? err.message : "Something went wrong";
      errorSeq += 1;
      // Loading again here could succeed, and leave the error on a working screen.
      await refresh(false);
    }
  }

  function dispose(): void {
    clearTimeout(waiting);
    clearTimeout(closeTimer);
  }

  return { refresh: () => refresh(), dispose };
}
