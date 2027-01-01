import { useEffect, useRef, useState } from "react";
import { KeyRound } from "lucide-react";

import { api } from "../lib/api";
import { useSaveFeedback } from "../lib/use-save-feedback";
import { ConfirmDialog } from "./ConfirmDialog";
import { FormField } from "./ui/form-field";
import { Input } from "./ui/input";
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
  const [confirmRemove, setConfirmRemove] = useState(false);
  const feedback = useSaveFeedback();
  const inputRef = useRef<HTMLInputElement>(null);
  const removeRef = useRef<HTMLButtonElement>(null);
  const swapped = useRef(false);

  // Saving a key replaces the form with Remove, and removing it brings the form
  // back; the focus was on what went away.
  useEffect(() => {
    if (!swapped.current) return;
    swapped.current = false;
    if (document.activeElement === document.body) (hasKey ? removeRef : inputRef).current?.focus();
  }, [hasKey]);

  async function save(aiKey: string | null) {
    if (feedback.pending) return;
    await feedback.run(
      async () => {
        const updated = await api.updateProject(projectId, { aiKey });
        setInput("");
        setConfirmRemove(false);
        swapped.current = updated.aiKey !== hasKey;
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
            ref={removeRef}
            type="button"
            onClick={() => {
              feedback.clear();
              setConfirmRemove(true);
            }}
            className="flex h-8 items-center rounded-md border border-interactive px-3 text-sm text-default focus-ring hover:bg-interactive-hover hover:text-error"
          >
            Remove
          </button>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (input.trim()) void save(input.trim());
          }}
        >
          <FormField
            label="OpenAI API key"
            labelClassName="mb-1.5 text-xs text-muted"
            error={feedback.error}
            errorClassName="mt-2.5 text-xs"
          >
            {(control) => (
              <div className="flex min-w-0 items-center gap-2">
                <Input
                  {...control}
                  ref={inputRef}
                  type="password"
                  autoComplete="off"
                  aria-label="OpenAI API key"
                  value={input}
                  onChange={(e) => {
                    setInput(e.target.value);
                    feedback.clear();
                  }}
                  placeholder="sk-…"
                  readOnly={feedback.pending}
                  className="h-8 flex-1 rounded-md sm:w-72 sm:flex-none"
                />
                <button
                  type="submit"
                  aria-disabled={feedback.pending || !input.trim()}
                  className="flex h-8 items-center rounded-md border border-interactive px-3 text-sm text-default focus-ring hover:bg-interactive-hover hover:text-emphasis aria-disabled:pointer-events-none aria-disabled:border-default aria-disabled:bg-elevated aria-disabled:text-muted aria-disabled:opacity-60"
                >
                  {feedback.pending ? "Saving…" : "Save"}
                </button>
              </div>
            )}
          </FormField>
        </form>
      )}
      {hasKey && feedback.error && !confirmRemove && (
        <StatusBanner className="mt-2.5 text-xs">{feedback.error}</StatusBanner>
      )}
      <ConfirmDialog
        open={confirmRemove}
        title="Remove OpenAI key?"
        description="This write-only key cannot be recovered from Tellfix. New reports will no longer be compared by what they mean; reports already compared keep their matches."
        confirmLabel="Remove key"
        busyLabel="Removing…"
        busy={feedback.pending}
        error={feedback.error}
        onCancel={() => {
          setConfirmRemove(false);
          feedback.clear();
        }}
        onConfirm={() => void save(null)}
      />
    </div>
  );
}
