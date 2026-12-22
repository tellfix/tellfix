import { PureComponent, useEffect, useState, type ReactNode } from "react";
import { isRouteErrorResponse, Link, useLocation, useNavigate, useRouteError } from "react-router";

import { isChunkLoadError, noteChunkReload, shouldReloadForChunk } from "../lib/chunk-reload";
import { SUPPORT_URL } from "../lib/support";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { Loading } from "./ui/loading";

export interface ErrorBoundaryProps {
  children: ReactNode;
  fallback?: (error: Error, reset: () => void) => ReactNode;
  variant?: "page" | "inline";
  resetKey?: string | number;
  onReset?: () => void;
}

interface BoundaryInnerProps {
  children: ReactNode;
  fallback?: (error: Error, reset: () => void) => ReactNode;
  variant: "page" | "inline";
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

function ErrorRecoveryLinks({ useRouterLink = false }: { useRouterLink?: boolean }) {
  return (
    <div className="mt-4 flex items-center justify-center gap-4 text-sm">
      {useRouterLink ? (
        <Link to="/" className="text-emphasis underline underline-offset-4">
          Go to projects
        </Link>
      ) : (
        <a href="/" className="text-emphasis underline underline-offset-4">
          Go to projects
        </a>
      )}
      {SUPPORT_URL && (
        <a href={SUPPORT_URL} target="_blank" rel="noreferrer" className="text-emphasis underline underline-offset-4">
          Contact support
        </a>
      )}
    </div>
  );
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

    if (this.props.variant === "inline") {
      // The browser keeps a failed import, so only a reload can fetch the code.
      // It is left to a click: the rest of the page may hold unsaved text.
      const chunkError = isChunkLoadError(error);
      const message = chunkError
        ? "Couldn't load this section. A new version of Tellfix may be available."
        : error.message;
      return (
        <div className="rounded-xl bg-elevated px-4 py-3.5">
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-error">{message}</p>
            <div className="flex shrink-0 items-center gap-2">
              {!chunkError && (
                <Button type="button" variant="secondary" size="sm" onClick={this.props.onReset}>
                  Try again
                </Button>
              )}
              <Button
                type="button"
                variant={chunkError ? "secondary" : "ghost"}
                size="sm"
                onClick={() => window.location.reload()}
              >
                Reload page
              </Button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <main
        id="main-content"
        tabIndex={-1}
        className="grid min-h-dvh place-items-center bg-background px-6 focus-ring-none"
      >
        <div role="alert" className="w-full max-w-md text-center">
          <h1 className="text-lg font-bold tracking-tight text-emphasis">Something went wrong</h1>
          <p className="mt-2 text-sm text-error">{error.message}</p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Button type="button" variant="secondary" onClick={this.props.onReset}>
              Try again
            </Button>
            <Button type="button" variant="ghost" onClick={() => window.location.reload()}>
              Reload page
            </Button>
          </div>
          <ErrorRecoveryLinks />
        </div>
      </main>
    );
  }
}

/** React error boundary with reset and reload recovery actions. */
export function ErrorBoundary({ children, fallback, variant = "page", resetKey, onReset }: ErrorBoundaryProps) {
  const [attempt, setAttempt] = useState(0);
  const handleReset = () => {
    setAttempt((n) => n + 1);
    onReset?.();
  };

  return (
    <ErrorBoundaryInner
      key={`${resetKey ?? ""}:${attempt}`}
      fallback={fallback}
      variant={variant}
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
  // The page's code is gone (a deploy since this tab loaded). Navigating again
  // can't help: the router and the browser both keep the failed import. A
  // reload fetches the new build, so do that once by ourselves.
  const chunkError = isChunkLoadError(routeError);
  const [reloading] = useState(() => chunkError && shouldReloadForChunk());

  useEffect(() => {
    if (!reloading) return;
    noteChunkReload();
    window.location.reload();
  }, [reloading]);

  const frame = cn(
    "grid place-items-center bg-background px-6",
    variant === "page" ? "min-h-dvh focus-ring-none" : "min-h-0 flex-1 py-16",
  );
  const Wrapper = variant === "page" ? "main" : "div";
  const wrapperProps = variant === "page" ? { id: "main-content", tabIndex: -1 } : {};

  if (reloading) {
    return (
      <Wrapper {...wrapperProps} className={frame}>
        <Loading />
      </Wrapper>
    );
  }

  if (chunkError) {
    return (
      <Wrapper {...wrapperProps} className={frame}>
        <div role="alert" className="w-full max-w-md text-center">
          <h1 className="text-lg font-bold tracking-tight text-emphasis">Something went wrong</h1>
          <p className="mt-2 text-sm text-error">
            This page couldn't be loaded. A new version of Tellfix may be available.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Button type="button" variant="secondary" onClick={() => window.location.reload()}>
              Reload page
            </Button>
          </div>
          <ErrorRecoveryLinks />
        </div>
      </Wrapper>
    );
  }

  return (
    <Wrapper {...wrapperProps} className={frame}>
      <div role="alert" className="w-full max-w-md text-center">
        <h1 className="text-lg font-bold tracking-tight text-emphasis">Something went wrong</h1>
        <p className="mt-2 text-sm text-error">{error.message}</p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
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
        <ErrorRecoveryLinks useRouterLink />
      </div>
    </Wrapper>
  );
}
