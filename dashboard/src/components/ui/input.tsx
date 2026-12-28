import * as React from "react";

import { cn } from "@/lib/utils";

function Input({ className, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      data-slot="input"
      className={cn(
        "h-10 w-full min-w-0 rounded-lg border border-interactive bg-transparent px-3 text-sm text-emphasis placeholder:text-muted focus-ring aria-invalid:border-error disabled:cursor-not-allowed disabled:border-default disabled:bg-elevated disabled:text-muted",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
