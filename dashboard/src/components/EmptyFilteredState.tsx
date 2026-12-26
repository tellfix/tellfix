import { cn } from "../lib/utils";
import { Button } from "./ui/button";

export interface EmptyFilteredStateProps {
  message: string;
  onReset?: () => void;
  resetLabel?: string;
  variant?: "page" | "compact";
  className?: string;
}

/** Empty state for a filtered list with an optional one-click reset action. */
export function EmptyFilteredState({
  message,
  onReset,
  resetLabel = "Clear filters",
  variant = "page",
  className,
}: EmptyFilteredStateProps) {
  if (variant === "compact") {
    return (
      <div className={cn("flex flex-wrap items-center justify-between gap-2 px-1 py-2", className)}>
        <p className="text-xs text-muted">{message}</p>
        {onReset && (
          <Button type="button" variant="secondary" size="sm" className="h-7 px-2.5 text-xs" onClick={onReset}>
            {resetLabel}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className={cn("flex flex-col items-center gap-3 pb-4 pt-10 text-center", className)}>
      <p className="text-sm text-muted">{message}</p>
      {onReset && (
        <Button type="button" variant="secondary" size="sm" onClick={onReset}>
          {resetLabel}
        </Button>
      )}
    </div>
  );
}
