import { createContext, useContext, useEffect } from "react";
import type { UIMatch } from "react-router";

/** Typed metadata attached to route objects in `App.tsx`. */
export interface RouteHandle {
  title?: string;
}

const DEFAULT_TITLE = "Tellfix · Dashboard";

export function formatPageTitle(title?: string | null): string {
  const trimmed = title?.trim();
  return trimmed ? `${trimmed} · Tellfix` : DEFAULT_TITLE;
}

export interface PageTitleController {
  /** `title` as the tab shows it, already formatted. */
  setOverride: (title: string) => void;
  clearOverride: (title: string) => void;
}

export const PageTitleContext = createContext<PageTitleController | null>(null);

export function routeTitleFromMatches(matches: readonly UIMatch[]): string | null {
  for (let i = matches.length - 1; i >= 0; i--) {
    const handle = matches[i]?.handle as RouteHandle | undefined;
    if (typeof handle?.title === "string" && handle.title.trim()) {
      return handle.title;
    }
  }
  return null;
}

/** Refines `document.title` once async route data (such as a report, feature, or project name) loads.
 *  `branded: false` leaves Tellfix's name off it. */
export function usePageTitle(title: string | null | undefined, { branded = true } = {}): void {
  const controller = useContext(PageTitleContext);
  useEffect(() => {
    const trimmed = title?.trim();
    if (!trimmed) return;
    const shown = branded ? formatPageTitle(trimmed) : trimmed;
    if (controller) {
      controller.setOverride(shown);
      return () => {
        controller.clearOverride(shown);
      };
    }
    const previous = document.title;
    document.title = shown;
    return () => {
      document.title = previous;
    };
  }, [controller, title, branded]);
}
