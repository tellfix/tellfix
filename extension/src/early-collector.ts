import { installEarlyCollector } from "@tellfix/widget/extension-bridge";

// Runs at `document_start` in the page MAIN world only on origins the user
// explicitly opted into via `scripting.registerContentScripts`. Buffers
// pre-click console and network entries in page memory until the widget mounts
// and drains them.
installEarlyCollector();
