import { createContext, useContext, useEffect, useRef } from "react";

export interface DismissLayer {
  id: number;
  priority: number;
  handler: () => void;
  /** Also claim Escape pressed with focus in the host page, ahead of the
   *  page's own handlers, while this layer is active. For page-wide modes
   *  such as comment picking, where focus legitimately sits on the page. */
  claimsPage?: boolean;
}

export interface DismissRegistry {
  register: (layer: DismissLayer) => () => void;
}

export const DismissContext = createContext<DismissRegistry | null>(null);

/** True while a form stays mounted inside a `[hidden]` wrapper (for example,
 *  during submitting or retryable error states). */
export const FormHiddenContext = createContext(false);

let nextLayerId = 1;

/**
 * Register an Escape dismiss handler while `active` is true.
 * Higher `priority` layers sit above lower ones; equal priorities use LIFO.
 * `claimsPage` (see `DismissLayer`) needs a `DismissLayerProvider` above.
 */
export function useDismissLayer(
  active: boolean,
  onDismiss: () => void,
  priority = 0,
  { claimsPage = false }: { claimsPage?: boolean } = {},
): void {
  const registry = useContext(DismissContext);
  const handlerRef = useRef(onDismiss);
  useEffect(() => {
    handlerRef.current = onDismiss;
  }, [onDismiss]);

  useEffect(() => {
    if (!active) return;
    if (registry) {
      return registry.register({
        id: nextLayerId++,
        priority,
        handler: () => handlerRef.current(),
        claimsPage,
      });
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      handlerRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, priority, registry, claimsPage]);
}
