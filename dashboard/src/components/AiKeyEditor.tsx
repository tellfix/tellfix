import { useEffect, useRef, useState } from "react";
import { KeyRound } from "lucide-react";

import { api, isAuthRedirect } from "../lib/api";
import { useSaveFeedback } from "../lib/use-save-feedback";
import { ConfirmDialog } from "./ConfirmDialog";
import { useLiveAnnouncer } from "./ui/live-announcer-context";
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
  const [removing, setRemoving] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const feedback = useSaveFeedback();
  const { announce } = useLiveAnnouncer();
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

  async function save(aiKey: string) {
    if (feedback.pending) return;
    await feedback.run(async () => {
      const updated = await api.updateProject(projectId, { aiKey });
      setInput("");
      swapped.current = updated.aiKey !== hasKey;
      onChange(updated.aiKey);
    }, "Key saved");
  }

  async function handleConfirmRemove() {
    if (removing) return;
    setRemoving(true);
    setRemoveError(null);
    try {
      const updated = await api.updateProject(projectId, { aiKey: null });
      setConfirmRemove(false);
      setInput("");
      swapped.current = updated.aiKey !== hasKey;
      announce("Key removed");
      onChange(updated.aiKey);
    } catch (e) {
      if (!isAuthRedirect(e)) setRemoveError((e as Error).message);
    } finally {
      setRemoving(false);
    }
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
            aria-disabled={removing}
            onClick={() => {
              if (removing) return;
              setRemoveError(null);
              setConfirmRemove(true);
            }}
            className="flex h-8 items-center rounded-md border border-default px-3 text-sm text-default focus-ring hover:bg-interactive-hover hover:text-error aria-disabled:pointer-events-none aria-disabled:opacity-50"
          >
            {removing ? "Removing…" : "Remove"}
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
            className="h-8 min-w-0 flex-1 rounded-md border border-interactive px-3 text-sm text-emphasis placeholder:text-muted focus-ring sm:w-72 sm:flex-none"
          />
          <button
            type="submit"
            aria-disabled={feedback.pending || !input.trim()}
            className="flex h-8 items-center rounded-md border border-default px-3 text-sm text-default focus-ring hover:bg-interactive-hover hover:text-emphasis aria-disabled:pointer-events-none aria-disabled:opacity-50"
          >
            {feedback.pending ? "Saving…" : "Save"}
          </button>
        </form>
      )}
      {feedback.error && <StatusBanner className="mt-2.5 text-xs">{feedback.error}</StatusBanner>}
      <ConfirmDialog
        open={confirmRemove}
        title="Remove OpenAI key?"
        description="This write-only key cannot be recovered from Tellfix. Semantic duplicate detection will stop immediately until you save a new key."
        confirmLabel="Remove key"
        busyLabel="Removing…"
        busy={removing}
        error={removeError}
        onCancel={() => {
          setConfirmRemove(false);
          setRemoveError(null);
        }}
        onConfirm={() => void handleConfirmRemove()}
      />
    </div>
  );
}
