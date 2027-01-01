import { useState, type ReactNode } from "react";
import { IconButton } from "./Buttons.tsx";
import { X } from "./icons.tsx";
import { useWidgetMessages } from "../lib/i18n/context.ts";

interface PanelHeaderProps {
  title: ReactNode;
  titleId?: string;
  logoUrl?: string;
  onClose: () => void;
  closeLabel?: string;
  closeAutoFocus?: boolean;
  className?: string;
}

/** Shared panel header with a semantic h2 heading and accessible close button. */
export function PanelHeader({
  title,
  titleId,
  logoUrl,
  onClose,
  closeLabel,
  closeAutoFocus,
  className = "mb-3",
}: PanelHeaderProps) {
  const m = useWidgetMessages();
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showLogo = Boolean(logoUrl && failedUrl !== logoUrl);
  return (
    <div className={`${className} flex items-center justify-between gap-2`}>
      <div className="flex min-w-0 items-center gap-2">
        {showLogo && (
          <img
            src={logoUrl}
            alt=""
            onError={() => setFailedUrl(logoUrl ?? null)}
            className="max-h-6 max-w-24 w-auto shrink-0 object-contain"
          />
        )}
        <h2 id={titleId} className="text-sm font-bold text-emphasis">
          {title}
        </h2>
      </div>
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
