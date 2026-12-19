import {
  SHORTCUT_MODES,
  SHORTCUT_MODE_LABELS,
  setShortcutMode,
  useShortcutMode,
  type ShortcutMode,
} from "../lib/keys";
import { cn } from "../lib/utils";
import {
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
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
