import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CompactActionButton } from "./Buttons.tsx";
import { ArrowUpRight, Check, Copy, X } from "./icons.tsx";
import { DiscardStrip } from "./DiscardStrip.tsx";
import { panelClass, type Position } from "../lib/position.ts";

function validHttpUrl(value?: string): string | undefined {
  if (!value) return undefined;
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.href;
  } catch {
    return undefined;
  }
  return undefined;
}

/** After Send: sending, sent, or failed. Also what shows while a recording
 *  finishes. */
export interface ResultProps {
  kind: "loading" | "success" | "error";
  /** The sent report's id, when the transport returned one. Not shown, as
   *  it is no use to the person who sent it; the panel carries it as
   *  `data-report-id` for a host that wants to read it. */
  id?: string;
  /** The dashboard URL for the sent report, when the transport returned one.
   *  When present and valid (http/https), shows Copy link and Open report actions. */
  url?: string;
  /** Why sending failed. On `loading`, what is under way: the built-in flow
   *  also shows this while a recording is finishing. Default "Sending…". */
  message?: string;
  /** What a success says: the built-in flow thanks a feature request
   *  differently from a bug report. */
  thanks?: string;
  /** The viewport corner it sits in. */
  position: Position;
  /** Close the widget. Unset while sending. On an error this throws the report away. */
  onClose?: () => void;
  /** On an error, go back and try again with the report as it was: the built-in
   *  flow returns to the form with what the user typed and said still in it.
   *  Unset when there is nothing to retry; then only Dismiss is offered. */
  onRetry?: () => void;
}

export function Result({
  kind,
  id,
  url,
  message,
  thanks = "Thanks! Feedback sent.",
  position,
  onClose,
  onRetry,
}: ResultProps) {
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<{ url: string; state: "copied" | "error" } | null>(null);
  const tryAgainRef = useRef<HTMLButtonElement>(null);
  const wasConfirmingRef = useRef(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const confirming = kind === "error" && !!onRetry && confirmDiscard;
  const safeUrl = validHttpUrl(url);
  const copyState = safeUrl && copyFeedback?.url === safeUrl ? copyFeedback.state : "idle";

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useLayoutEffect(() => {
    if (wasConfirmingRef.current && !confirming) {
      tryAgainRef.current?.focus();
    }
    wasConfirmingRef.current = confirming;
  }, [confirming]);

  const handleDismiss = () => {
    if (onRetry) setConfirmDiscard(true);
    else onClose?.();
  };

  const handleCopy = async () => {
    if (!safeUrl) return;
    // An earlier copy's reset must not wipe what this one says.
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(safeUrl);
      if (!mountedRef.current) return;
      setCopyFeedback({ url: safeUrl, state: "copied" });
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        if (mountedRef.current) setCopyFeedback(null);
      }, 1800);
    } catch {
      if (!mountedRef.current) return;
      setCopyFeedback({ url: safeUrl, state: "error" });
    }
  };

  return (
    <div
      tabIndex={-1}
      className={`${panelClass(position)} w-72 rounded-2xl bg-elevated p-4 shadow-3xl focus-ring-none`}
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
          {safeUrl ? (
            <>
              <div className="mt-4 flex items-center gap-3">
                <CompactActionButton
                  onClick={() => {
                    void handleCopy();
                  }}
                  className="whitespace-nowrap rounded-lg bg-brand px-2.5 py-1.5 font-bold text-on-brand hover:bg-brand-hover active:bg-brand-hover"
                >
                  {copyState === "copied" ? (
                    <Check className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <Copy className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>{copyState === "copied" ? "Copied" : "Copy link"}</span>
                </CompactActionButton>
                <a
                  href={safeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[24px] min-w-[24px] pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] items-center gap-0.5 whitespace-nowrap rounded-md text-xs font-bold text-emphasis hover:text-default focus-ring"
                >
                  <span>Open report</span>
                  <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
                </a>
                <CompactActionButton
                  onClick={onClose}
                  className="ml-auto whitespace-nowrap text-muted hover:text-emphasis"
                >
                  Close
                </CompactActionButton>
              </div>
              <p
                role="status"
                aria-live="polite"
                className={copyState === "error" ? "mt-2 text-xs text-muted" : "sr-only"}
              >
                {copyState === "copied"
                  ? "Link copied to clipboard."
                  : copyState === "error"
                    ? "Couldn't copy link. Use Open report instead."
                    : ""}
              </p>
            </>
          ) : (
            <CompactActionButton onClick={onClose} className="mt-3 text-muted hover:text-emphasis">
              Close
            </CompactActionButton>
          )}
        </div>
      )}

      {kind === "error" && (
        <div>
          {/* A server's message can carry an unbroken URL or id: it wraps
              anywhere rather than running out of the panel, and the icon
              keeps its size beside it. */}
          <p role="alert" aria-live="assertive" className="flex items-start gap-2 text-sm text-error">
            <X className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{message ?? "Something went wrong"}</span>
          </p>
          {confirming ? (
            <DiscardStrip
              message="Discard this draft?"
              onKeep={() => setConfirmDiscard(false)}
              onDiscard={() => {
                setConfirmDiscard(false);
                onClose?.();
              }}
              className="mt-3"
            />
          ) : (
            <div className="mt-3 flex gap-3">
              {onRetry && (
                <CompactActionButton ref={tryAgainRef} onClick={onRetry} className="text-emphasis hover:text-default">
                  Try again
                </CompactActionButton>
              )}
              <CompactActionButton onClick={handleDismiss} className="text-muted hover:text-emphasis">
                Dismiss
              </CompactActionButton>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
