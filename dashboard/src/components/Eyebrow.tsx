import type { ReactNode } from "react";

import { cn } from "../lib/utils";

/** A section label: small and quiet, in the sentence case it is written in. */
export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={cn("text-xs text-muted", className)}>{children}</span>
  );
}
