import { PureComponent, useEffect, useState, type ReactNode } from "react";
import type { Position } from "../lib/position.ts";
import { ERROR_TEXT, LOADING_DELAY_MS, LOADING_TEXT } from "../lib/vanilla-status.ts";

// Corner status popovers and error boundary for `<TellfixWidget />` while
// `./widget-ui.tsx` (and the full Tailwind stylesheet) is loading or failed.
// Styled via `launcherCss` so appearance matches the vanilla `widget.js` loader.

export interface LoadingStatusPopoverProps {
  position: Position;
  aboveLauncher: boolean;
}

export function LoadingStatusPopover({ position, aboveLauncher }: LoadingStatusPopoverProps) {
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
        {LOADING_TEXT}
      </p>
    </div>
  );
}

export interface ErrorStatusPopoverProps {
  position: Position;
  aboveLauncher: boolean;
  onRetry: () => void;
  onDismiss: () => void;
}

export function ErrorStatusPopover({ position, aboveLauncher, onRetry, onDismiss }: ErrorStatusPopoverProps) {
  return (
    <div data-tellfix-status="error" data-position={position} data-above-launcher={aboveLauncher ? "true" : undefined}>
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
        <span>{ERROR_TEXT}</span>
      </p>
      <div data-tellfix-status-actions="">
        <button type="button" data-tellfix-action="retry" onClick={onRetry}>
          Try again
        </button>
        <button type="button" data-tellfix-action="dismiss" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    </div>
  );
}

interface WidgetErrorBoundaryProps {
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
  }

  override render(): ReactNode {
    return this.state.hasError ? this.props.fallback : this.props.children;
  }
}
