import { Keyboard } from "lucide-react";

import {
  SHORTCUT_MODES,
  SHORTCUT_MODE_LABELS,
  setShortcutMode,
  useShortcutMode,
  type ShortcutMode,
} from "../lib/keys";
import { cn } from "../lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";

function onModeChange(value: string) {
  if (value === "single" || value === "alt" || value === "off") {
    setShortcutMode(value);
  }
}

/** Radio items for choosing how single-character shortcuts behave. */
export function ShortcutModeRadioItems({ className }: { className?: string }) {
  const mode = useShortcutMode();
  return (
    <>
      <DropdownMenuLabel className={cn("text-xs font-normal text-muted", className)}>
        Keyboard shortcuts
      </DropdownMenuLabel>
      <DropdownMenuRadioGroup value={mode} onValueChange={onModeChange}>
        {SHORTCUT_MODES.map((m: ShortcutMode) => (
          <DropdownMenuRadioItem key={m} value={m}>
            {SHORTCUT_MODE_LABELS[m]}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </>
  );
}

/** Compact mobile header control for changing the dashboard shortcut mode. */
export function MobileShortcutModeMenu() {
  const mode = useShortcutMode();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Keyboard shortcuts: ${SHORTCUT_MODE_LABELS[mode]}`}
        title={`Keyboard shortcuts: ${SHORTCUT_MODE_LABELS[mode]}`}
        className="shrink-0 rounded-md p-1.5 text-muted outline-none hover:bg-interactive-hover hover:text-emphasis focus-visible:ring-[3px] focus-visible:ring-focus data-[state=open]:bg-interactive-hover data-[state=open]:text-emphasis"
      >
        <Keyboard className="h-4 w-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <ShortcutModeRadioItems />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
