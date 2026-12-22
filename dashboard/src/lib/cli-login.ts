// The code `tellfix login` shows in a terminal: eight consonants, read as two
// groups of four (`WDJB-MJHT`). The backend makes them (auth/tokens.ts) and
// takes them however they were typed; this is the page's side of that.

const LETTERS = "BCDFGHJKLMNPQRSTVWXZ";
const LENGTH = 8;

function lettersOf(input: string): string {
  return [...input.toUpperCase()].filter((letter) => LETTERS.includes(letter)).join("");
}

/** The code as the terminal shows it, from however it was typed or pasted
 *  (`wdjb mjht`, a link's `?code=`); null when it cannot be one. A character
 *  no code has (a vowel, a digit) is a mistake, not noise to drop. */
export function userCodeFrom(input: string): string | null {
  const typed = input.toUpperCase().replaceAll(/[\s-]/g, "");
  if (typed.length !== LENGTH || lettersOf(typed) !== typed) return null;
  return `${typed.slice(0, 4)}-${typed.slice(4)}`;
}

/** What the code field shows as it is typed into: the letters a code can
 *  have, upper-cased, with the dash put in after the fourth. */
export function typedUserCode(input: string): string {
  const letters = lettersOf(input).slice(0, LENGTH);
  return letters.length > 4 ? `${letters.slice(0, 4)}-${letters.slice(4)}` : letters;
}

/** Whether a login was asked for by the Tellfix browser extension, which
 *  names itself "Tellfix for Chrome" (or Firefox, Edge or Safari) where the CLI gives the
 *  machine's name. The approval page then speaks of the extension. */
export function fromBrowserExtension(clientName: string): boolean {
  return /^Tellfix for (Chrome|Firefox|Edge|Safari)$/.test(clientName);
}

/** The name the Shopify app's connect step gives its login
 *  (backend/src/routes/shopify.ts). */
const SHOPIFY_CLIENT_PREFIX = "Shopify: ";

/** The store a login asking under the Shopify app's name says it is for, or
 *  null for any other login. Like every client name it is what the asker
 *  chose to call itself, so it changes the words, never what is granted. */
export function shopifyStoreOf(clientName: string): string | null {
  if (!clientName.startsWith(SHOPIFY_CLIENT_PREFIX)) return null;
  const store = clientName.slice(SHOPIFY_CLIENT_PREFIX.length).trim();
  return /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(store) ? store : null;
}
