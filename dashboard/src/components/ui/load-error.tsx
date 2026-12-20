import type { ReactNode } from "react";
import { Link } from "react-router";
import { CircleAlert } from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "./button";

export interface LoadErrorProps {
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  backLink?: { to: string; label: string };
  variant?: "page" | "section" | "inline";
  compact?: boolean;
  className?: string;
  children?: ReactNode;
}

/** Shared load-failure alert with an optional Try again action and secondary navigation link. */
export function LoadError({
  message,
  onRetry,
  retryLabel = "Try again",
  backLink,
  variant = "section",
  compact = false,
  className,
  children,
}: LoadErrorProps) {
  if (variant === "page") {
    return (
      <div className={cn("grid min-h-dvh place-items-center bg-background px-6", className)}>
        <div role="alert" className="w-full max-w-md text-center">
          <p className="text-sm text-error">{message}</p>
          {onRetry && (
            <Button type="button" variant="secondary" className="mt-6" onClick={onRetry}>
              {retryLabel}
            </Button>
          )}
          {backLink && (
            <div className="mt-4">
              <Link to={backLink.to} className="text-sm text-emphasis underline underline-offset-4">
                {backLink.label}
              </Link>
            </div>
          )}
          {children}
        </div>
      </div>
    );
  }

  if (variant === "inline") {
    return (
      <div
        role="alert"
        className={cn(
          "flex flex-wrap items-center justify-between gap-3",
          !compact && "rounded-xl bg-error px-4 py-3",
          className,
        )}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          {!compact && <CircleAlert className="size-4 shrink-0 text-error" aria-hidden />}
          <p className={cn(compact ? "text-xs" : "text-sm", "text-error")}>{message}</p>
        </div>
        {(onRetry || backLink) && (
          <div className="flex shrink-0 items-center gap-3">
            {backLink && (
              <Link to={backLink.to} className="text-sm text-emphasis underline underline-offset-4">
                {backLink.label}
              </Link>
            )}
            {onRetry && (
              <Button type="button" variant="secondary" size="sm" className="shrink-0" onClick={onRetry}>
                {retryLabel}
              </Button>
            )}
          </div>
        )}
        {children}
      </div>
    );
  }

  return (
    <div role="alert" className={cn("flex flex-col items-start gap-3", className)}>
      <p className="text-sm text-error">{message}</p>
      {(onRetry || backLink) && (
        <div className="flex flex-wrap items-center gap-3">
          {onRetry && (
            <Button type="button" variant="secondary" size="sm" onClick={onRetry}>
              {retryLabel}
            </Button>
          )}
          {backLink && (
            <Link to={backLink.to} className="text-sm text-emphasis underline underline-offset-4">
              {backLink.label}
            </Link>
          )}
        </div>
      )}
      {children}
    </div>
  );
}
