import { browserApi } from "./browser-api.ts";
import { API_URL, BROWSER } from "./config.ts";
import { ask, type PopupMessage } from "./messages.ts";
import { createPopupController } from "./popup-controller.ts";
import { showPopupError } from "./popup-view.ts";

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

void targetTab()
  .then((tabId) => {
    if (tabId === undefined) {
      showPopupError(root, "Open a page to report on, then click the Tellfix button.");
      return;
    }
    const controller = createPopupController({
      root,
      tabId,
      send,
      openTab: (url) => ext.tabs.create({ url }),
      requestPermission: (origin) => ext.permissions.request({ origins: [`${origin}/*`] }),
      close: () => window.close(),
      // Safari gives no host access on install, not even to the Tellfix server.
      ...(BROWSER === "safari" && {
        requestAccess: () => ext.permissions.request({ origins: [`${new URL(API_URL).origin}/*`] }),
      }),
    });
    void controller.refresh();
  })
  .catch((err: unknown) => {
    showPopupError(
      root,
      err instanceof Error ? err.message : "Open a page to report on, then click the Tellfix button.",
    );
  });
