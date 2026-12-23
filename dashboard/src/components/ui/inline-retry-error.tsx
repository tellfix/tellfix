import { cn } from "@/lib/utils";
import { Button } from "./button";
import { StatusBanner } from "./status-banner";

export interface InlineRetryErrorProps {
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}

/**
 * Compact inline load error with a Retry action, matching the secondary-panel
 * pattern in SimilarReports: accessible StatusBanner (`role="alert"`) paired
 * with a small ghost Button.
 */
export function InlineRetryError({ message, onRetry, retryLabel = "Retry", className }: InlineRetryErrorProps) {
  return (
    <div className={cn("flex items-center justify-between gap-3 text-xs", className)}>
      <StatusBanner as="span" className="min-w-0 wrap-anywhere">
        {message}
      </StatusBanner>
      {onRetry && (
        <Button type="button" size="sm" variant="ghost" onClick={onRetry}>
          {retryLabel}
        </Button>
      )}
    </div>
  );
}
