import { browserApi } from "./browser-api.ts";
import { ask, type PopupMessage, type Status } from "./messages.ts";
import { drawPopup } from "./popup-view.ts";

// The toolbar button's popup. Opening it is the click that lets the
// extension work on the tab (activeTab); everything it does goes through the
// background.

const ext = browserApi();
const root = document.getElementById("popup")!;
const send = <T>(message: PopupMessage) => ask<T>((m) => ext.runtime.sendMessage(m), message);

/** The tab the popup was opened over. `?tab=` names it instead, for the
 *  browser test, which opens this page in a tab of its own. */
async function targetTab(): Promise<number | undefined> {
  const named = Number(new URLSearchParams(location.search).get("tab"));
  if (Number.isInteger(named) && named > 0) return named;
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  return tab?.id;
}

let error: string | null = null;
let waiting: ReturnType<typeof setTimeout> | undefined;

async function refresh(tabId: number): Promise<void> {
  clearTimeout(waiting);
  let status: Status;
  try {
    status = await send<Status>({ type: "status", tabId });
  } catch (err) {
    root.textContent = err instanceof Error ? err.message : "The Tellfix extension didn't answer. Try again.";
    return;
  }
  const act = (message: PopupMessage, after?: (result: unknown) => void) => () => {
    error = null;
    send(message).then(
      (result) => (after ? after(result) : refresh(tabId)),
      (err: unknown) => {
        error = err instanceof Error ? err.message : "Something went wrong";
        void refresh(tabId);
      },
    );
  };
  drawPopup(
    root,
    status,
    {
      signIn: act({ type: "sign-in" }),
      cancelSignIn: act({ type: "cancel-sign-in" }),
      signOut: act({ type: "sign-out" }),
      refreshProjects: act({ type: "refresh-projects" }),
      chooseProject: (projectId) => act({ type: "choose-project", tabId, projectId })(),
      open: act({ type: "open", tabId }, () => window.close()),
    },
    error,
  );
  // While a sign-in waits on the dashboard, check on it.
  if (status.login) waiting = setTimeout(() => void refresh(tabId), 1500);
}

void targetTab().then((tabId) => {
  if (tabId === undefined) root.textContent = "Open a page to report on, then click the Tellfix button.";
  else void refresh(tabId);
});
