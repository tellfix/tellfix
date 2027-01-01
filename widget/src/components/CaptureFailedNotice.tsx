import type { RefObject } from "react";
import { CompactActionButton } from "./Buttons.tsx";
import { ImageOff, RotateCcw } from "./icons.tsx";
import { useWidgetMessages } from "../lib/i18n/context.ts";

export interface CaptureFailedNoticeProps {
  /** Composer-specific explanation shown when screenshot capture fails. */
  message: string;
  /** Retry capturing the screenshot in place without leaving the composer. */
  onRetry?: () => void;
  /** Dismiss the failed screenshot state (e.g. restore "Add a screenshot"). */
  onDismiss?: () => void;
  /** Optional ref for restoring keyboard focus to the Retry capture button. */
  retryButtonRef?: RefObject<HTMLButtonElement | null>;
  /** Spacing classes applied to the outer notice container. */
  className?: string;
}

/** Inline alert shown in a composer when screenshot capture fails, with optional
 *  one-click retry and dismiss actions. */
export function CaptureFailedNotice({
  message,
  onRetry,
  onDismiss,
  retryButtonRef,
  className,
}: CaptureFailedNoticeProps) {
  const m = useWidgetMessages();
  return (
    <div
      role="alert"
      aria-live="assertive"
      className={`${className ? `${className} ` : ""}flex flex-col gap-1.5 rounded-lg bg-background p-3 text-xs text-default`}
    >
      <div className="flex items-start gap-2">
        <ImageOff className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" />
        <span>{message}</span>
      </div>
      {(onRetry || onDismiss) && (
        <div className="flex flex-wrap items-center gap-3 pl-5.5">
          {onRetry && (
            <CompactActionButton
              ref={retryButtonRef}
              onClick={onRetry}
              className="-ml-1.5 px-1.5 font-bold text-emphasis hover:bg-interactive-hover"
            >
              <RotateCcw className="h-3 w-3" /> {m.markupRetryCapture}
            </CompactActionButton>
          )}
          {onDismiss && (
            <CompactActionButton onClick={onDismiss} className="text-muted hover:text-emphasis">
              {m.removeScreenshot}
            </CompactActionButton>
          )}
        </div>
      )}
    </div>
  );
}
