import { browserApi } from "./browser-api.ts";
import { ask, type PopupMessage } from "./messages.ts";
import { createPopupController } from "./popup-controller.ts";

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

void targetTab().then((tabId) => {
  if (tabId === undefined) {
    root.textContent = "Open a page to report on, then click the Tellfix button.";
    return;
  }
  const controller = createPopupController({
    root,
    tabId,
    send,
    openTab: (url) => ext.tabs.create({ url }),
    close: () => window.close(),
  });
  void controller.refresh();
});
