import { Check, Copy } from "lucide-react";

import { useFlash } from "../lib/flash";
import { useLiveAnnouncer } from "./ui/live-announcer-context";

export function CopyButton({
  text,
  label = "Copy",
  copiedAnnouncement = "Copied to clipboard",
  onCopied,
}: {
  text: string;
  label?: string;
  copiedAnnouncement?: string;
  onCopied?: () => void;
}) {
  const [copied, flashCopied] = useFlash(1500);
  const { announce } = useLiveAnnouncer();

  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          flashCopied();
          announce(copiedAnnouncement, "polite");
          onCopied?.();
        });
      }}
      className="flex shrink-0 items-center gap-1 rounded-md border border-interactive px-2 py-1 text-xs text-muted focus-ring hover:bg-interactive-hover hover:text-emphasis"
    >
      {copied ? (
        <Check className="h-3 w-3 text-emphasis" aria-hidden="true" />
      ) : (
        <Copy className="h-3 w-3" aria-hidden="true" />
      )}
      {copied ? "Copied" : label}
    </button>
  );
}
