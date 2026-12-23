import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { cn } from "../lib/utils";

const CONTROL = "a[href], button, input, select, textarea, summary, [tabindex]";

/** A box that scrolls, and that the keyboard can scroll too. It takes a Tab
 *  stop, and the name that goes with it, only while its content doesn't fit and
 *  holds no control to tab to instead. Safari has no Tab stop of its own for
 *  one; other browsers do, without a name. */
export function ScrollRegion({
  label,
  as: Tag = "div",
  className,
  children,
}: {
  label: string;
  /** Not a list, quote or paragraph: the role would replace theirs. */
  as?: "div" | "pre";
  className: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement & HTMLPreElement>(null);
  const [tabStop, setTabStop] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () =>
      setTabStop(
        (el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth) && el.querySelector(CONTROL) === null,
      );
    measure();
    // Its own size, and what is in it: a full box doesn't grow with its content.
    const size = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    size?.observe(el);
    const content = new MutationObserver(measure);
    content.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      size?.disconnect();
      content.disconnect();
    };
  }, []);

  return (
    <Tag
      ref={ref}
      className={cn("focus-ring focus-ring-inset", className)}
      {...(tabStop && { tabIndex: 0, role: "group", "aria-label": label })}
    >
      {children}
    </Tag>
  );
}
