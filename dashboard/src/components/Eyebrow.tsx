import type { ReactNode } from "react";

import { cn } from "../lib/utils";

/** A section label: small and quiet, in the sentence case it is written in. */
export function Eyebrow({
  as: Tag = "span",
  children,
  className,
}: {
  as?: "h2" | "h3" | "span";
  children: ReactNode;
  className?: string;
}) {
  return <Tag className={cn("text-xs text-muted", className)}>{children}</Tag>;
}
