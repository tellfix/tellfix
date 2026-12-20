import * as React from "react"

import { cn } from "@/lib/utils"

/** Something is on its way. Words, not a spinner or a skeleton: the
 *  dashboard has no motion (design-rules.test.ts). */
function Loading({
  label = "Loading…",
  className,
  ...props
}: React.ComponentProps<"span"> & { label?: string }) {
  return (
    <span data-slot="loading" role="status" className={cn("text-sm text-muted", className)} {...props}>
      {label}
    </span>
  )
}

export { Loading }
