import { useState } from "react";
import { KeyRound } from "lucide-react";

import { api, isAuthRedirect } from "../lib/api";
import { ConfirmDeleteDialog } from "./ConfirmDeleteDialog";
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
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  async function save(aiKey: string | null) {
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateProject(projectId, { aiKey });
      setInput("");
      onChange(updated.aiKey);
    } catch (e) {
      if (!isAuthRedirect(e)) setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmRemove() {
    setSaving(true);
    setRemoveError(null);
    try {
      const updated = await api.updateProject(projectId, { aiKey: null });
      setConfirmRemove(false);
      setInput("");
      onChange(updated.aiKey);
    } catch (e) {
      if (!isAuthRedirect(e)) setRemoveError((e as Error).message);
    } finally {
      setSaving(false);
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
            type="button"
            disabled={saving}
            onClick={() => {
              setRemoveError(null);
              setConfirmRemove(true);
            }}
            className="flex h-8 items-center rounded-md border border-default px-3 text-sm text-default focus-ring enabled:hover:bg-interactive-hover enabled:hover:text-error disabled:opacity-50"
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
          className="flex min-w-0 items-center gap-2"
        >
          <input
            type="password"
            autoComplete="off"
            aria-label="OpenAI API key"
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setError(null);
            }}
            placeholder="sk-…"
            disabled={saving}
            className="h-8 min-w-0 flex-1 rounded-md border border-interactive px-3 text-sm text-emphasis placeholder:text-muted focus-ring disabled:opacity-50 sm:w-72 sm:flex-none"
          />
          <button
            type="submit"
            disabled={saving || !input.trim()}
            className="flex h-8 items-center rounded-md border border-default px-3 text-sm text-default focus-ring enabled:hover:bg-interactive-hover enabled:hover:text-emphasis disabled:opacity-50"
          >
            Save
          </button>
        </form>
      )}
      {error && <StatusBanner className="mt-2.5 text-xs">{error}</StatusBanner>}
      <ConfirmDeleteDialog
        open={confirmRemove}
        title="Remove OpenAI key?"
        description="This write-only key cannot be recovered from Tellfix. Semantic duplicate detection will stop immediately until you save a new key."
        confirmLabel="Remove key"
        busyLabel="Removing…"
        busy={saving}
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
