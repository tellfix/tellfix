import { Check, Copy } from "lucide-react";

import { useFlash } from "../lib/flash";

export function CopyButton({
  text,
  label = "Copy",
  onCopied,
}: {
  text: string;
  label?: string;
  onCopied?: () => void;
}) {
  const [copied, flashCopied] = useFlash(1500);

  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          flashCopied();
          onCopied?.();
        });
      }}
      className="flex shrink-0 items-center gap-1 rounded-md border border-interactive px-2 py-1 text-xs text-muted hover:bg-interactive-hover hover:text-emphasis focus-ring"
    >
      {copied ? <Check className="h-3 w-3 text-emphasis" /> : <Copy className="h-3 w-3" />}
      {copied ? "Copied" : label}
    </button>
  );
}
