import { CompactActionButton } from "./Buttons.tsx";
import { Check } from "./icons.tsx";
import { useWidgetMessages } from "../lib/i18n/context.ts";
import { formatMessage } from "../lib/i18n/types.ts";
import { panelClass, type Position } from "../lib/position.ts";

/** What the notice says when the project wrote nothing of its own. */
export const DEFAULT_FIXED_NOTICE = "Thanks for reporting it. The team has fixed it.";

/** "Fixed since you reported it": shown once, on the visit after a bug
 *  report this browser sent was resolved, when the project turned it on. */
export interface FixedNoticeProps {
  /** How many of this browser's reports were fixed. */
  count: number;
  /** The project's own words; the default when null. */
  message: string | null;
  /** The viewport corner it sits in. */
  position: Position;
  /** Whether the launcher sits in the same corner: the notice stands clear of it. */
  aboveLauncher: boolean;
  onClose: () => void;
}

export function FixedNotice({ count, message, position, aboveLauncher, onClose }: FixedNoticeProps) {
  const m = useWidgetMessages();
  const clear = aboveLauncher ? (position.startsWith("bottom") ? "mb-16" : "mt-16") : "";
  return (
    <div role="status" className={`${panelClass(position)} ${clear} w-72 rounded-2xl bg-elevated p-4 shadow-3xl`}>
      <p className="flex items-start gap-2 text-sm text-emphasis">
        <Check className="mt-0.5 h-4 w-4 shrink-0" />
        <span className="min-w-0 font-bold [overflow-wrap:anywhere]">
          {count === 1 ? m.fixedSingleTitle : formatMessage(m.fixedMultipleTitle, { count })}
        </span>
      </p>
      <p className="mt-2 whitespace-pre-line text-sm text-default [overflow-wrap:anywhere]">
        {message ?? m.fixedDefaultBody}
      </p>
      <CompactActionButton onClick={onClose} className="mt-3 text-muted hover:text-emphasis">
        {m.dismiss}
      </CompactActionButton>
    </div>
  );
}
