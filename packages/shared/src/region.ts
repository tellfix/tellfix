/** The React component a marked element belongs to. Only on React pages, and
 *  only as good as the build: a production build usually has minified names
 *  and no source. */
export interface ComponentInfo {
  /** Component names, outermost first, ending with the one that rendered the
   *  element (the JSX owners, not every wrapper in the tree). */
  stack: string[];
  /** Where the element is written, from a development build. `file` is as the
   *  dev server or bundler names it, e.g. `src/billing/Card.tsx`. */
  source?: { file: string; line: number; column?: number };
}

/** The area the end-user highlighted, in CSS pixels relative to the viewport.
 *  `selector` is a best-effort CSS path to the DOM element the region was
 *  drawn around: the deepest common ancestor of what it encloses, else the
 *  smallest element covering it (silently captured for later AI ticket-writing). */
export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
  selector?: string;
  /** The React component of that element, on a React page. */
  component?: ComponentInfo;
}
