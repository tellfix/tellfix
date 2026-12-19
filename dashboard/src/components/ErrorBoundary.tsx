import { PureComponent, useState, type ReactNode } from "react";
import { isRouteErrorResponse, useLocation, useNavigate, useRouteError } from "react-router-dom";

import { cn } from "../lib/utils";
import { Button } from "./ui/button";

export interface ErrorBoundaryProps {
  children: ReactNode;
  fallback?: (error: Error, reset: () => void) => ReactNode;
  resetKey?: string | number;
  onReset?: () => void;
}

interface BoundaryInnerProps {
  children: ReactNode;
  fallback?: (error: Error, reset: () => void) => ReactNode;
  onReset: () => void;
}

interface BoundaryInnerState {
  error: Error | null;
}

function toError(value: unknown): Error {
  if (value instanceof Error) return value;
  if (isRouteErrorResponse(value)) {
    return new Error(value.statusText || `Request failed (${value.status})`);
  }
  return new Error(typeof value === "string" && value ? value : "An unexpected error occurred.");
}

class ErrorBoundaryInner extends PureComponent<BoundaryInnerProps, BoundaryInnerState> {
  static getDerivedStateFromError(error: unknown): BoundaryInnerState {
    return { error: toError(error) };
  }

  constructor(props: BoundaryInnerProps) {
    super(props);
    this.state = { error: null };
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback) return this.props.fallback(error, this.props.onReset);

    return (
      <div className="grid min-h-dvh place-items-center bg-background px-6">
        <div role="alert" className="w-full max-w-md text-center">
          <h1 className="text-lg font-bold tracking-tight text-emphasis">Something went wrong</h1>
          <p className="mt-2 text-sm text-error">{error.message}</p>
          <div className="mt-6 flex items-center justify-center gap-3">
            <Button type="button" variant="secondary" onClick={this.props.onReset}>
              Try again
            </Button>
            <Button type="button" variant="ghost" onClick={() => window.location.reload()}>
              Reload page
            </Button>
          </div>
        </div>
      </div>
    );
  }
}

/** React error boundary with reset and reload recovery actions. */
export function ErrorBoundary({ children, fallback, resetKey, onReset }: ErrorBoundaryProps) {
  const [attempt, setAttempt] = useState(0);
  const handleReset = () => {
    setAttempt((n) => n + 1);
    onReset?.();
  };

  return (
    <ErrorBoundaryInner
      key={`${resetKey ?? ""}:${attempt}`}
      fallback={fallback}
      onReset={handleReset}
    >
      {children}
    </ErrorBoundaryInner>
  );
}

/** React Router errorElement fallback supporting full-page and nested layout views. */
export function RouteErrorFallback({ variant = "page" }: { variant?: "page" | "section" }) {
  const routeError = useRouteError();
  const navigate = useNavigate();
  const location = useLocation();
  const error = toError(routeError);

  return (
    <div
      className={cn(
        "grid place-items-center bg-background px-6",
        variant === "page" ? "min-h-dvh" : "min-h-0 flex-1 py-16",
      )}
    >
      <div role="alert" className="w-full max-w-md text-center">
        <h1 className="text-lg font-bold tracking-tight text-emphasis">Something went wrong</h1>
        <p className="mt-2 text-sm text-error">{error.message}</p>
        <div className="mt-6 flex items-center justify-center gap-3">
          <Button
            type="button"
            variant="secondary"
            // the same entry again, state included: a report opened from the
            // inbox keeps its queue (J/K stepping, Back to the right row)
            onClick={() =>
              void navigate(
                { pathname: location.pathname, search: location.search, hash: location.hash },
                { replace: true, state: location.state },
              )
            }
          >
            Try again
          </Button>
          <Button type="button" variant="ghost" onClick={() => window.location.reload()}>
            Reload page
          </Button>
        </div>
      </div>
    </div>
  );
}
