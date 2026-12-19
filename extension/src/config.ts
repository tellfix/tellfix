// Settings fixed when the extension is built (scripts/build.mjs), not read at
// run time: a store-reviewed extension can't be pointed elsewhere after the
// fact. TELLFIX_API_URL picks the Tellfix it talks to, for self-hosting and
// development; the default is Tellfix Cloud.

declare const __TELLFIX_API_URL__: string;
declare const __TELLFIX_BROWSER__: "chrome" | "firefox";

export const API_URL: string = __TELLFIX_API_URL__;
export const BROWSER: "chrome" | "firefox" = __TELLFIX_BROWSER__;

/** What the sign-in is called in the dashboard's approval page and its list
 *  of API tokens. */
export const CLIENT_NAME = BROWSER === "firefox" ? "Tellfix for Firefox" : "Tellfix for Chrome";
