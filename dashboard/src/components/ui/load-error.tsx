import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import { Button } from "./button";

export interface LoadErrorProps {
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  variant?: "page" | "section" | "inline";
  compact?: boolean;
  className?: string;
  children?: ReactNode;
}

/** Shared load-failure alert with an optional Try again action. */
export function LoadError({
  message,
  onRetry,
  retryLabel = "Try again",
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
        <p className={cn(compact ? "text-xs" : "text-sm", "text-error")}>{message}</p>
        {onRetry && (
          <Button type="button" variant="secondary" size="sm" className="shrink-0" onClick={onRetry}>
            {retryLabel}
          </Button>
        )}
        {children}
      </div>
    );
  }

  return (
    <div role="alert" className={cn("flex flex-col items-start gap-3", className)}>
      <p className="text-sm text-error">{message}</p>
      {onRetry && (
        <Button type="button" variant="secondary" size="sm" onClick={onRetry}>
          {retryLabel}
        </Button>
      )}
      {children}
    </div>
  );
}
