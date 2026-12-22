import { createApi } from "./api.ts";
import { browserApi } from "./browser-api.ts";
import { createBackground } from "./background-core.ts";
import { API_URL, BROWSER, CLIENT_NAME } from "./config.ts";

// The background service worker (Chrome, Safari) or event page (Firefox): wires the
// background (background-core.ts) to the browser and to Tellfix.

const ext = browserApi();
const background = createBackground({
  ext,
  api: createApi(API_URL),
  clientName: CLIENT_NAME,
  dashboardUrl: API_URL,
  portPatterns: BROWSER === "chrome",
});

ext.runtime.onMessage.addListener((message, sender, respond) => {
  background.handle(message, sender).then(
    (result) => respond({ ok: true, result: result ?? null }),
    (err: unknown) => respond({ ok: false, error: err instanceof Error ? err.message : "Something went wrong" }),
  );
  // the answer comes later
  return true;
});

ext.commands.onCommand.addListener((command, tab) => {
  void background.handleCommand(command, tab);
});

// Listened for so an update starts the background, which then registers the
// log collectors again.
ext.runtime.onInstalled.addListener(() => void background.restoreAutoCapture());

void background.restoreAutoCapture();

void background.resume();
