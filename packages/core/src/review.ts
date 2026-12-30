// Review links, on the visitor's side. A review link is a page of the host's
// site with `?tellfix_review=<token>` added. As Tellfix starts, the token is
// taken off the address, so it isn't left in the address bar, in the history
// or in the URL of every report, and kept in the tab's session storage, so it
// lasts for every page of the site the tab goes on to, until the tab closes.
// Not a cookie: nothing of it goes to the host's own server. Whether it still
// works is the backend's to say, on every page load and every report.

/** The query parameter a review link adds to a page's address. */
export const REVIEW_LINK_PARAM = "tellfix_review";

const KEY = "tellfix:review";

/** What a token looks like: the backend's are `tfr_` and base64url. Anything
 *  else is not kept. */
const TOKEN = /^[A-Za-z0-9_-]{1,200}$/;

/**
 * The review link this tab's session came through: from the page's address
 * when it has one (which also takes it off the address), else the one kept
 * earlier in the session. Null without one, and on a server.
 */
export function takeReviewToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const url = new URL(window.location.href);
    const fromAddress = url.searchParams.get(REVIEW_LINK_PARAM);
    if (fromAddress !== null) {
      url.searchParams.delete(REVIEW_LINK_PARAM);
      window.history.replaceState(window.history.state, "", url.href);
      if (TOKEN.test(fromAddress)) {
        keep(fromAddress);
        return fromAddress;
      }
    }
    return kept();
  } catch {
    // A sandboxed frame may refuse the storage or the history.
    return null;
  }
}

/** Drops the kept token, once the backend has said it no longer works. */
export function forgetReviewToken(): void {
  try {
    globalThis.sessionStorage?.removeItem(KEY);
  } catch {
    // nothing kept to forget
  }
}

/** Keeps the token when the browser lets it: refused (blocked site data, a
 *  full quota), it still serves this page view. */
function keep(token: string): void {
  try {
    window.sessionStorage.setItem(KEY, token);
  } catch {
    // this page view only
  }
}

/** Where a project that hid the widget, or has targeting rules that may, is
 *  remembered, per project key. Holds only that: nothing about the visitor. */
const holdKey = (projectKey: string) => `tellfix:link-only:${projectKey}`;

/** Whether this project hid the widget, or had targeting rules, on the
 *  browser's last page load. */
export function rememberedHold(projectKey: string): boolean {
  try {
    return globalThis.localStorage?.getItem(holdKey(projectKey)) === "1";
  } catch {
    return false;
  }
}

/** Remembers the backend's latest answer, so the next page load of a
 *  link-only or targeted project holds its launcher back instead of flashing
 *  it up. */
export function rememberHold(projectKey: string, hold: boolean): void {
  try {
    if (hold) globalThis.localStorage?.setItem(holdKey(projectKey), "1");
    else globalThis.localStorage?.removeItem(holdKey(projectKey));
  } catch {
    // blocked site data: every page load shows the launcher until told not to
  }
}

function kept(): string | null {
  try {
    const token = window.sessionStorage.getItem(KEY);
    return token && TOKEN.test(token) ? token : null;
  } catch {
    return null;
  }
}
