import { useState } from "react";
import { KeyRound } from "lucide-react";

import { api } from "../lib/api";
import { useSaveFeedback } from "../lib/use-save-feedback";
import { StatusBanner } from "./ui/status-banner";

/** The project's own OpenAI key, which lets duplicate detection compare what
 *  reports mean. Write-only: once saved, only that there is one shows. */
export function AiKeyEditor({
  projectId,
  hasKey,
  onChange,
}: {
  projectId: string;
  hasKey: boolean;
  onChange: (hasKey: boolean) => void;
}) {
  const [input, setInput] = useState("");
  const feedback = useSaveFeedback();

  async function save(aiKey: string | null) {
    await feedback.run(
      async () => {
        const updated = await api.updateProject(projectId, { aiKey });
        setInput("");
        onChange(updated.aiKey);
      },
      aiKey === null ? "Key removed" : "Key saved",
    );
  }

  return (
    <div>
      <p className="mb-3 text-sm text-default">
        {hasKey
          ? "Similar reports are compared by what they mean, with your OpenAI key, as well as by page, element, console errors and wording. Each new report's text, transcripts and page title are sent to OpenAI for this."
          : "Similar reports are found by page, element, console errors and wording. Add an OpenAI key of your own to compare what they mean too. Each new report's text, transcripts and page title are then sent to OpenAI once with it, billed to you."}
      </p>
      {hasKey ? (
        <div className="flex items-center gap-2">
          <span className="flex h-8 items-center gap-1.5 rounded-md bg-interactive-hover px-3 text-sm text-default">
            <KeyRound className="h-3 w-3 text-muted" /> Key saved
          </span>
          <button
            type="button"
            disabled={feedback.pending}
            onClick={() => void save(null)}
            className="flex h-8 items-center rounded-md border border-default px-3 text-sm text-default enabled:hover:bg-interactive-hover enabled:hover:text-error disabled:opacity-50"
          >
            {feedback.pending ? "Removing…" : "Remove"}
          </button>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (input.trim()) void save(input.trim());
          }}
          className="flex min-w-0 items-center gap-2"
        >
          <input
            type="password"
            autoComplete="off"
            aria-label="OpenAI API key"
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              feedback.clear();
            }}
            placeholder="sk-…"
            disabled={feedback.pending}
            className="h-8 min-w-0 flex-1 rounded-md border border-interactive px-3 text-sm text-emphasis placeholder:text-muted focus-ring disabled:opacity-50 sm:w-72 sm:flex-none"
          />
          <button
            type="submit"
            disabled={feedback.pending || !input.trim()}
            className="flex h-8 items-center rounded-md border border-default px-3 text-sm text-default enabled:hover:bg-interactive-hover enabled:hover:text-emphasis disabled:opacity-50"
          >
            {feedback.pending ? "Saving…" : "Save"}
          </button>
        </form>
      )}
      {feedback.saved && (
        <StatusBanner variant="status" className="mt-2.5 text-xs">
          {feedback.saved}
        </StatusBanner>
      )}
      {feedback.error && <StatusBanner className="mt-2.5 text-xs">{feedback.error}</StatusBanner>}
    </div>
  );
}
