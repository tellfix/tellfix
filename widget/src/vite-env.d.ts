/// <reference types="vite/client" />

/** Each sibling bundle's content hash, keyed by file name, which the
 *  `widget.js` build writes in (vite.config.ts). Undefined in dev and tests. */
declare const __TELLFIX_SIBLINGS__: Readonly<Record<string, string>> | undefined;
