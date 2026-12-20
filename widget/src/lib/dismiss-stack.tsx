import { useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { isTellfixEvent } from "./shadow-host.ts";
import { DismissContext, type DismissLayer, type DismissRegistry } from "./use-dismiss-layer.ts";

/**
 * Shared Escape dismiss stack. Registers layers from outermost (lowest
 * priority) to innermost (highest priority, ties broken by LIFO) so a single
 * `keydown` listener invokes only the topmost active layer on Escape.
 *
 * Escape from inside the widget is handled as it bubbles out of the shadow
 * root, after the widget's own controls had their say. Escape from the host
 * page is left to the page, unless an active layer `claimsPage`: then it is
 * taken in the capture phase, before the page's handlers can act on it or
 * stop it.
 */
export function DismissLayerProvider({
  hostEl,
  children,
}: {
  hostEl?: HTMLElement | null;
  children: ReactNode;
}) {
  const layersRef = useRef<DismissLayer[]>([]);

  const registry = useMemo<DismissRegistry>(
    () => ({
      register(layer) {
        layersRef.current.push(layer);
        return () => {
          layersRef.current = layersRef.current.filter((item) => item.id !== layer.id);
        };
      },
    }),
    [],
  );

  useEffect(() => {
    const handled = new WeakSet<Event>();
    const dismiss = (e: KeyboardEvent) => {
      if (handled.has(e)) return;

      let top: DismissLayer | undefined;
      for (const candidate of layersRef.current) {
        if (!top || candidate.priority >= top.priority) {
          top = candidate;
        }
      }
      if (!top) return;

      handled.add(e);
      e.preventDefault();
      e.stopPropagation();
      top.handler();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) dismiss(e);
    };
    const onPageKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || isTellfixEvent(e)) return;
      if (layersRef.current.some((layer) => layer.claimsPage)) dismiss(e);
    };

    const shadow = hostEl?.shadowRoot ?? null;
    shadow?.addEventListener("keydown", onKeyDown as EventListener);
    window.addEventListener("keydown", onPageKeyDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onPageKeyDown, true);
      shadow?.removeEventListener("keydown", onKeyDown as EventListener);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [hostEl]);

  return <DismissContext.Provider value={registry}>{children}</DismissContext.Provider>;
}

/**
 * Provides a local `DismissLayerProvider` only when none exists above in the
 * tree, so standalone components (such as `@tellfix/widget/markup`) share the
 * same layered Escape behavior without nesting duplicate providers inside `App`.
 */
export function EnsureDismissLayerProvider({ children }: { children: ReactNode }) {
  const existing = useContext(DismissContext);
  if (existing) return <>{children}</>;
  return <DismissLayerProvider>{children}</DismissLayerProvider>;
}
