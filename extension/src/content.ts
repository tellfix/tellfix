import { browserApi } from "./browser-api.ts";
import { listen } from "./relay.ts";

// The content script, injected into the tab with the widget (relay.ts says
// what it does). Injected again on every click of the toolbar button: the
// first copy listens and later ones find it and stop.

const KEY = "__tellfixExtensionRelay";
const scope = globalThis as unknown as Record<string, boolean>;
if (!scope[KEY]) {
  scope[KEY] = true;
  const ext = browserApi();
  listen(window, (message) => ext.runtime.sendMessage(message));
}
