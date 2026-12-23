import type { ReactNode } from "react";
import { IconButton } from "./Buttons.tsx";
import { X } from "./icons.tsx";
import { useWidgetMessages } from "../lib/i18n/context.ts";

export interface PanelHeaderProps {
  title: ReactNode;
  titleId?: string;
  onClose: () => void;
  closeLabel?: string;
  closeAutoFocus?: boolean;
  className?: string;
}

/** Shared panel header with a semantic h2 heading and accessible close button. */
export function PanelHeader({
  title,
  titleId,
  onClose,
  closeLabel,
  closeAutoFocus,
  className = "mb-3",
}: PanelHeaderProps) {
  const m = useWidgetMessages();
  return (
    <div className={`${className} flex items-center justify-between gap-2`}>
      <h2 id={titleId} className="text-sm font-bold text-emphasis">
        {title}
      </h2>
      <IconButton
        onClick={onClose}
        aria-label={closeLabel ?? m.close}
        autoFocus={closeAutoFocus}
        className="-mr-1 text-muted hover:text-emphasis"
      >
        <X className="h-4 w-4" />
      </IconButton>
    </div>
  );
}
