import { SCRIPT_SELECTOR } from "./config.ts";

// Shared classic <script> loader for sibling bundles (`widget-app.js`,
// `widget-capture-screenshot.js`, `widget-capture-record.js`).
//
// A classic <script>, not `import()`: a module fetch from a customer's page is
// cross-origin and would need CORS headers on our static files. A script tag
// needs nothing the page doesn't already allow for `widget.js`: the same host,
// and the same nonce, which is passed on for a page whose CSP allows scripts
// by nonce.
//
// Each sibling keeps its file name from release to release, and `widget.js`
// asks for it with a hash of its contents (`widget-app.js?v=1a2b3c4d`), so a
// release is never served from an old cache while a page that loaded an
// older `widget.js` still finds every file it asks for.

/** The content hash of each sibling, written into `widget.js` when it is
 *  built after them (vite.config.ts). Absent in dev and tests. */
const VERSIONS: Readonly<Record<string, string>> =
  typeof __TELLFIX_SIBLINGS__ === "undefined" ? {} : __TELLFIX_SIBLINGS__;

/** Resolve a sibling file against the tag that loaded us, dropping its query
 *  string, and add `version` as `?v=` when there is one. */
export function siblingUrl(file: string, scriptSrc: string, version = VERSIONS[file]): string {
  const url = new URL(file, scriptSrc);
  url.search = version ? `?v=${encodeURIComponent(version)}` : "";
  return url.href;
}

// Read at eval time - for a classic <script src> this is our own tag. The
// fallback is the same one embed.ts uses for the tag it reads config from.
const ownScript: HTMLScriptElement | null =
  (document.currentScript as HTMLScriptElement | null) ?? document.querySelector<HTMLScriptElement>(SCRIPT_SELECTOR);

/** The URL of the script tag that loaded the widget, captured at eval time. */
export const ownScriptSrc: string = ownScript?.src ?? "";

/** The tag's nonce, for a CSP that allows scripts by nonce. The browser
 *  hides it from the attribute once the page has loaded; the property keeps
 *  it. */
const ownNonce: string = ownScript?.nonce ?? "";

/** Default timeout for loading a sibling bundle. A request that hangs (a proxy
 *  holding it open, a CDN stall) would otherwise leave every open or capture
 *  waiting on it forever, with no retry. */
export const SIBLING_LOAD_TIMEOUT_MS = 10_000;

/** Create a cached loader for one sibling script that publishes `T` on
 *  `window[globalKey]`. A failed or timed-out load is forgotten, and its tag
 *  taken back out of `<head>`, so the next attempt tries again from scratch. */
export function createSiblingLoader<T>(file: string, globalKey: string) {
  let loading: Promise<T> | null = null;

  const published = () => (window as unknown as Record<string, T | undefined>)[globalKey];

  return function load(src = ownScriptSrc, timeoutMs = SIBLING_LOAD_TIMEOUT_MS, nonce = ownNonce): Promise<T> {
    // Here already: it arrived after an earlier attempt gave up on it.
    const late = loading ? undefined : published();
    if (late) loading = Promise.resolve(late);
    loading ??= new Promise<T>((resolve, reject) => {
      const script = document.createElement("script");
      const fail = (err: Error) => {
        clearTimeout(timer);
        script.onload = null;
        script.onerror = null;
        script.remove();
        reject(err);
      };
      const timer = setTimeout(() => fail(new Error(`Timed out loading ${file}`)), timeoutMs);
      script.src = siblingUrl(file, src);
      script.async = true;
      if (nonce) script.nonce = nonce;
      script.onload = () => {
        clearTimeout(timer);
        const value = published();
        if (value) resolve(value);
        else fail(new Error(`${file} loaded but published nothing`));
      };
      script.onerror = () => fail(new Error(`Couldn't load ${file}`));
      document.head.appendChild(script);
    }).catch((err: unknown) => {
      loading = null;
      throw err;
    });
    return loading;
  };
}
