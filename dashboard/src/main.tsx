import { type CSSProperties, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { SessionProvider } from "@hono/auth-js/react";
import { RouterProvider } from "react-router/dom";
import { Toaster } from "sonner";

import "./index.css";
import "./lib/authConfig";
import { createAppRouter, preloadPages } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { initAnalytics, trackPageview } from "./lib/analytics";
import { movedTo } from "./lib/moved-host";
import { LiveAnnouncerProvider } from "./components/ui/live-announcer";
import { TooltipProvider } from "./components/ui/tooltip";

const moved = movedTo(window.location);
if (moved) {
  // Don't render: the page is leaving, and its API calls would go out unsigned.
  window.location.replace(moved);
} else {
  const router = createAppRouter();
  initAnalytics();
  trackPageview();
  let path = window.location.pathname;
  let preloaded = false;
  const preloadWhenIdle = () => {
    preloaded = true;
    // After the first page is up, so its code and data go first.
    const preload = () => void preloadPages();
    if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(preload);
    else window.setTimeout(preload, 1000);
  };
  if (router.state.initialized) preloadWhenIdle();
  router.subscribe(({ location, initialized }) => {
    if (initialized && !preloaded) preloadWhenIdle();
    if (location.pathname === path) return;
    path = location.pathname;
    trackPageview();
  });
  const root = document.getElementById("root");
  if (!root) throw new Error("Root element #root not found");
  createRoot(root).render(
    <StrictMode>
      <ErrorBoundary>
        <SessionProvider>
          <LiveAnnouncerProvider>
            <TooltipProvider>
              <RouterProvider router={router} />
            </TooltipProvider>
          </LiveAnnouncerProvider>
          {/* One for the app, at the root so a toast outlives the screen that raised
              it. Dark like the page (Sonner doesn't follow it), on our surfaces,
              a raised panel with no border. */}
          <Toaster
            theme="dark"
            position="bottom-right"
            style={
              {
                "--normal-bg": "var(--bg-elevated)",
                "--normal-border": "var(--bg-elevated)",
                "--normal-text": "var(--text-emphasis)",
              } as CSSProperties
            }
          />
        </SessionProvider>
      </ErrorBoundary>
    </StrictMode>,
  );
}
