import { PureComponent, useEffect, useRef, useState, type ReactNode } from "react";
import type { Position } from "../lib/position.ts";
import { useWidgetMessages } from "../lib/i18n/context.ts";
import { LOADING_DELAY_MS, returnFocus } from "../lib/vanilla-status.ts";

// Corner status popovers and error boundary for `<TellfixWidget />` while
// `./widget-ui.tsx` (and the full Tailwind stylesheet) is loading or failed.
// Styled via `launcherCss` so appearance matches the vanilla `widget.js` loader.

interface LoadingStatusPopoverProps {
  position: Position;
  aboveLauncher: boolean;
}

export function LoadingStatusPopover({ position, aboveLauncher }: LoadingStatusPopoverProps) {
  const m = useWidgetMessages();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), LOADING_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  if (!visible) return null;

  return (
    <div
      data-tellfix-status="loading"
      data-position={position}
      data-above-launcher={aboveLauncher ? "true" : undefined}
    >
      <p role="status" aria-live="polite">
        {m.opening}
      </p>
    </div>
  );
}

interface ErrorStatusPopoverProps {
  position: Position;
  aboveLauncher: boolean;
  /** Left out once trying again has failed too: a reload is what's left. */
  onRetry?: () => void;
  onDismiss: () => void;
}

export function ErrorStatusPopover({ position, aboveLauncher, onRetry, onDismiss }: ErrorStatusPopoverProps) {
  const m = useWidgetMessages();
  const ref = useRef<HTMLDivElement>(null);
  const focused = useRef(false);

  useEffect(() => {
    const root = ref.current?.getRootNode();
    const before = document.activeElement;
    return () => {
      if (root && focused.current) returnFocus(root, before);
    };
  }, []);

  return (
    <div
      ref={ref}
      data-tellfix-status="error"
      data-position={position}
      data-above-launcher={aboveLauncher ? "true" : undefined}
      onFocus={() => (focused.current = true)}
      onBlur={(e) => {
        // Removing the focused button may blur it with nothing focused next.
        if (e.relatedTarget) focused.current = false;
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onDismiss();
      }}
    >
      <p role="alert" aria-live="assertive" data-tellfix-status-error="">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </svg>
        <span>{onRetry ? m.loadFailed : m.loadFailedReload}</span>
      </p>
      <div data-tellfix-status-actions="">
        {onRetry && (
          <button type="button" data-tellfix-action="retry" onClick={onRetry}>
            {m.tryAgain}
          </button>
        )}
        <button type="button" data-tellfix-action="dismiss" onClick={onDismiss}>
          {m.dismiss}
        </button>
      </div>
    </div>
  );
}

interface WidgetErrorBoundaryProps {
  onError: () => void;
  fallback: ReactNode;
  children: ReactNode;
}

interface WidgetErrorBoundaryState {
  hasError: boolean;
}

export class WidgetErrorBoundary extends PureComponent<WidgetErrorBoundaryProps, WidgetErrorBoundaryState> {
  static getDerivedStateFromError(): WidgetErrorBoundaryState {
    return { hasError: true };
  }

  constructor(props: WidgetErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  override componentDidCatch(error: unknown): void {
    console.error("[tellfix] couldn't load widget UI", error);
    this.props.onError();
  }

  override render(): ReactNode {
    return this.state.hasError ? this.props.fallback : this.props.children;
  }
}
