import type { ReactNode } from "react";

import { cn } from "../lib/utils";

/** Centered empty/placeholder state: an icon on a raised tile, then the title. */
export function EmptyState({
  icon,
  title,
  children,
  className,
}: {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center text-center", className)}>
      <div className="grid h-12 w-12 place-items-center rounded-xl bg-elevated text-muted [&_svg]:size-5">
        {icon}
      </div>
      <p className="mt-5 text-sm text-emphasis">{title}</p>
      {children}
    </div>
  );
}
