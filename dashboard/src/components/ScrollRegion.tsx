import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from "react";

import { cn } from "../lib/utils";

export interface ScrollRegionProps {
  /** Accessible name announced when the container overflows and takes focus. */
  label: string;
  /** Element tag to render. Restricted to generic/preformatted elements so
   *  region/group roles never override native list, quote, or paragraph roles. */
  as?: "div" | "pre";
  /** Use role="region" for primary panels; omit for compact cards (role="group")
   *  to keep screen-reader landmark rotors concise. */
  landmark?: boolean;
  className?: string;
  children: ReactNode;
}

/** Scrollable container that only joins the keyboard tab order (tabIndex=0) and
 *  exposes an accessible role/label when its content actually overflows. */
export function ScrollRegion({ label, as = "div", landmark = false, className, children }: ScrollRegionProps) {
  const ref = useRef<HTMLElement | null>(null);
  const setRef = useCallback((el: HTMLElement | null) => {
    ref.current = el;
  }, []);
  const [overflowing, setOverflowing] = useState(false);
  const overflowingRef = useRef(false);

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const next = el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth;
    if (next !== overflowingRef.current) {
      overflowingRef.current = next;
      setOverflowing(next);
    }
  }, []);

  useLayoutEffect(() => {
    measure();
  }, [children, measure]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    const mo = typeof MutationObserver === "function" ? new MutationObserver(measure) : null;
    mo?.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [measure]);

  const role = overflowing ? (landmark ? "region" : "group") : undefined;
  const classes = cn("focus-ring focus-ring-inset", className);

  if (as === "pre") {
    return (
      <pre
        ref={setRef}
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrollable region must be keyboard-focusable when overflowing (WCAG 2.1.1)
        tabIndex={overflowing ? 0 : undefined}
        role={role}
        aria-label={overflowing ? label : undefined}
        className={classes}
      >
        {children}
      </pre>
    );
  }

  return (
    <div
      ref={setRef}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrollable region must be keyboard-focusable when overflowing (WCAG 2.1.1)
      tabIndex={overflowing ? 0 : undefined}
      role={role}
      aria-label={overflowing ? label : undefined}
      className={classes}
    >
      {children}
    </div>
  );
}
