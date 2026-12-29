import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * What an open modal does with the keyboard: focus starts on `initialRef`, Tab
 * stays inside `dialogRef`, Escape calls `onEscape`, the page behind doesn't
 * scroll, and focus goes back where it was on close. Does nothing while
 * `active` is false.
 */
export function useModalFocus({
  active = true,
  dialogRef,
  initialRef,
  onEscape,
}: {
  active?: boolean;
  dialogRef: RefObject<HTMLElement | null>;
  initialRef: RefObject<HTMLElement | null>;
  onEscape: () => void;
}): void {
  const onEscapeRef = useRef(onEscape);
  useEffect(() => {
    onEscapeRef.current = onEscape;
  }, [onEscape]);

  useEffect(() => {
    if (!active) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    initialRef.current?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onEscapeRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) {
        e.preventDefault();
        dialog.focus();
        return;
      }
      const focused = document.activeElement;
      if (e.shiftKey) {
        if (focused === first || !dialog.contains(focused)) {
          e.preventDefault();
          last.focus();
        }
      } else if (focused === last || !dialog.contains(focused)) {
        e.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", onKey, true);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = "";
      if (previous && previous.isConnected) previous.focus();
    };
  }, [active, dialogRef, initialRef]);
}
