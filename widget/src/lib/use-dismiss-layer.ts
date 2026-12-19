import { createContext, useContext, useEffect, useRef } from "react";

export interface DismissLayer {
  id: number;
  priority: number;
  handler: () => void;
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
 */
export function useDismissLayer(active: boolean, onDismiss: () => void, priority = 0): void {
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
  }, [active, priority, registry]);
}
