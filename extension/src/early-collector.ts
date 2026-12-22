import { startExtensionLog } from "@tellfix/widget/extension-log";

// Runs in the page's own world, as the page starts to load, on the sites the
// person switched "Auto-capture logs" on for and nowhere else
// (background-core.ts registers it). The widget reads the log it starts.

startExtensionLog();
