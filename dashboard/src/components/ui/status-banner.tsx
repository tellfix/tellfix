import type { HTMLAttributes, ReactNode } from "react";

import { cn } from "@/lib/utils";

export type StatusBannerVariant = "error" | "status";
export type StatusBannerElement = "p" | "span" | "div";

export interface StatusBannerProps extends HTMLAttributes<HTMLElement> {
  variant?: StatusBannerVariant;
  as?: StatusBannerElement;
  children?: ReactNode;
}

/**
 * Shared accessible status/error banner matching WCAG 2.2 Techniques ARIA19
 * (`variant="error"` -> `role="alert"`) and ARIA22 (`variant="status"` ->
 * `role="status"`). Never steals keyboard focus.
 */
export function StatusBanner({ variant = "error", as = "p", className, children, ...props }: StatusBannerProps) {
  const Tag = as;
  const isError = variant === "error";

  return (
    <Tag
      role={isError ? "alert" : "status"}
      aria-live={isError ? "assertive" : "polite"}
      aria-atomic="true"
      className={cn(isError ? "text-error" : "text-default", className)}
      {...props}
    >
      {children}
    </Tag>
  );
}
