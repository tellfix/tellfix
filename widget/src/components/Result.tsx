import { useEffect } from "react";
import { Check, X } from "./icons.tsx";
import { panelClass, type Position } from "../lib/position.ts";

const SUCCESS_DISMISS_MS = 3000;

/** After Send: sending, sent, or failed. Also what shows while a recording
 *  finishes. */
export interface ResultProps {
  kind: "loading" | "success" | "error";
  /** The sent report's id, when the transport returned one. Not shown, as
   *  it is no use to the person who sent it; the panel carries it as
   *  `data-report-id` for a host that wants to read it. */
  id?: string;
  /** Why sending failed. On `loading`, what is under way: the built-in flow
   *  also shows this while a recording is finishing. Default "Sending…". */
  message?: string;
  /** What a success says: the built-in flow thanks a feature request
   *  differently from a bug report. */
  thanks?: string;
  /** The viewport corner it sits in. */
  position: Position;
  /** Close the widget. Unset while sending. The built-in success closes
   *  itself after a few seconds. On an error this throws the report away. */
  onClose?: () => void;
  /** On an error, go back and try again with the report as it was: the built-in
   *  flow returns to the form with what the user typed and said still in it.
   *  Unset when there is nothing to retry; then only Dismiss is offered. */
  onRetry?: () => void;
}

export function Result({
  kind,
  id,
  message,
  thanks = "Thanks! Feedback sent.",
  position,
  onClose,
  onRetry,
}: ResultProps) {
  // success is a confirmation, not a decision - dismiss itself. Errors stay.
  useEffect(() => {
    if (kind !== "success" || !onClose) return;
    const t = setTimeout(onClose, SUCCESS_DISMISS_MS);
    return () => clearTimeout(t);
  }, [kind, onClose]);
  return (
    <div
      tabIndex={-1}
      className={`${panelClass(position)} w-72 rounded-2xl bg-elevated p-4 shadow-3xl outline-none`}
      data-report-id={id}
    >
      {/* Static words, not a spinner: the ellipsis says it is under way. */}
      {kind === "loading" && (
        <p role="status" aria-live="polite" className="text-sm text-default [overflow-wrap:anywhere]">
          {message ?? "Sending…"}
        </p>
      )}

      {kind === "success" && (
        <div>
          <p role="status" aria-live="polite" className="flex items-start gap-2 text-sm text-emphasis">
            <Check className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{thanks}</span>
          </p>
          <button
            onClick={onClose}
            className="mt-3 rounded-md text-xs text-muted outline-none hover:text-emphasis focus-visible:ring-[3px] focus-visible:ring-focus"
          >
            Close
          </button>
        </div>
      )}

      {kind === "error" && (
        <div>
          {/* A server's message can carry an unbroken URL or id: it wraps
              anywhere rather than running out of the panel, and the icon
              keeps its size beside it. */}
          <p role="alert" aria-live="assertive" className="flex items-start gap-2 text-sm text-error">
            <X className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {message ?? "Something went wrong"}
            </span>
          </p>
          <div className="mt-3 flex gap-3">
            {onRetry && (
              <button
                onClick={onRetry}
                className="rounded-md text-xs text-emphasis outline-none hover:text-default focus-visible:ring-[3px] focus-visible:ring-focus"
              >
                Try again
              </button>
            )}
            <button
              onClick={onClose}
              className="rounded-md text-xs text-muted outline-none hover:text-emphasis focus-visible:ring-[3px] focus-visible:ring-focus"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
