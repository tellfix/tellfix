import type { ReactNode } from "react";

import { cn } from "../lib/utils";

export interface CodePaneProps {
  file: string;
  code: string;
  /** Accessible label for the scrollable code region. Defaults to `${file} code snippet`. */
  ariaLabel?: string;
  /** Wrap long single-line snippets (such as HTML script tags) instead of scrolling horizontally. */
  wrap?: boolean;
  children: ReactNode;
}

/** Shared copyable code block matching the dashboard's elevated surface and focus rules. */
export function CodePane({ file, code, ariaLabel, wrap = false, children }: CodePaneProps) {
  return (
    <div className="overflow-hidden rounded-xl bg-elevated">
      <div className="flex items-center justify-between gap-3 px-3 pt-2">
        <span className="text-xs text-muted">{file}</span>
        {children}
      </div>
      <pre
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrollable code region needs keyboard focus
        tabIndex={0}
        role="region"
        aria-label={ariaLabel ?? `${file} code snippet`}
        className={cn(
          "overflow-x-auto p-3 text-xs leading-relaxed text-default focus-ring focus-ring-inset",
          wrap && "whitespace-pre-wrap break-all",
        )}
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}
