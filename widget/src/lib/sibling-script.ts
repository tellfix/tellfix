import { SCRIPT_SELECTOR } from "./config.ts";

// Shared classic <script> loader for sibling bundles (`widget-app.js`,
// `widget-capture-screenshot.js`, `widget-capture-record.js`).
//
// A classic <script>, not `import()`: a module fetch from a customer's page is
// cross-origin and would need CORS headers on our static files. A script tag
// needs nothing the page doesn't already allow for `widget.js`.

/** Resolve a sibling file against the tag that loaded us, dropping any query string. */
export function siblingUrl(file: string, scriptSrc: string): string {
  return new URL(file, scriptSrc).href;
}

/** The URL of the script tag that loaded the widget, captured at eval time. */
export const ownScriptSrc: string =
  (document.currentScript as HTMLScriptElement | null)?.src ??
  document.querySelector<HTMLScriptElement>(SCRIPT_SELECTOR)?.src ??
  "";

/** Default timeout for loading a sibling bundle. A request that hangs (a proxy
 *  holding it open, a CDN stall) would otherwise leave every open or capture
 *  waiting on it forever, with no retry. */
export const SIBLING_LOAD_TIMEOUT_MS = 30_000;

/** Create a cached loader for one sibling script that publishes `T` on
 *  `window[globalKey]`. A failed or timed-out load is forgotten, and its tag
 *  taken back out of `<head>`, so the next attempt tries again from scratch. */
export function createSiblingLoader<T>(file: string, globalKey: string) {
  let loading: Promise<T> | null = null;

  return function load(src = ownScriptSrc, timeoutMs = SIBLING_LOAD_TIMEOUT_MS): Promise<T> {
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
      script.onload = () => {
        clearTimeout(timer);
        const value = (window as unknown as Record<string, T | undefined>)[globalKey];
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
