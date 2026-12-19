import { useEffect, useRef } from "react";
import { X } from "lucide-react";

import { Tip } from "./ui/tooltip";

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Lightbox({ src, onClose }: { src: string; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (focusables.length === 0) {
        e.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) {
        e.preventDefault();
        dialog.focus();
        return;
      }
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === first || !dialog.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !dialog.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
      if (previous && previous.isConnected) previous.focus();
    };
  }, []);

  // Opens and closes at once, the image alone on the page's own background.
  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Full size image"
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center bg-background p-4 sm:p-8"
      onClick={onClose}
    >
      <img
        src={src}
        alt="Full size"
        className="max-h-full max-w-full rounded-lg object-contain"
        onClick={(e) => e.stopPropagation()}
      />
      <Tip label="Close" keys="Esc" side="left">
        <button
          ref={closeRef}
          onClick={onClose}
          aria-label="Close"
          aria-keyshortcuts="Escape"
          className="absolute right-4 top-4 rounded-full border border-default bg-elevated p-2 text-muted outline-none hover:text-emphasis focus-visible:ring-[3px] focus-visible:ring-focus"
        >
          <X className="h-5 w-5" />
        </button>
      </Tip>
    </div>
  );
}
