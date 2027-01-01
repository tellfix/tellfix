import { useState } from "react";
import { Plus, Smartphone, X } from "lucide-react";

import { api, isAuthRedirect } from "../lib/api";
import { StatusBanner } from "./ui/status-banner";
import { normalizeAppId } from "../lib/utils";
import { Button } from "./ui/button";

/** The bundle IDs and package names a project takes reports from, beside its
 *  domains. A filter against mistakes, not a lock: an app's ID travels as
 *  plain text in the report, so the help says so. */
export function AppsEditor({
  projectId,
  apps,
  onChange,
}: {
  projectId: string;
  apps: string[];
  onChange: (next: string[]) => void;
}) {
  const [input, setInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(next: string[], onSuccess?: () => void) {
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateProject(projectId, { allowedApps: next });
      onChange(updated.allowedApps);
      onSuccess?.();
    } catch (e) {
      if (!isAuthRedirect(e)) setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  function add() {
    if (saving) return;
    setError(null);
    const id = normalizeAppId(input);
    if (!id) {
      setError("Enter a bundle ID or package name like com.acme.app");
      return;
    }
    if (apps.includes(id)) {
      setInput("");
      return;
    }
    void save([...apps, id], () => setInput(""));
  }

  return (
    <div>
      <p className="mb-3 text-sm text-default">
        {apps.length === 0 &&
          "Reports are accepted from any iOS or Android app. Add your app's bundle ID or package name to keep out debug builds and copied keys. "}
        <span className="text-muted">
          An app's ID is sent as plain text, so this stops mistakes, not someone who has your project key.
        </span>
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        {apps.map((id) => (
          <span
            key={id}
            className="flex h-8 items-center gap-1.5 rounded-md bg-interactive-hover pl-3 pr-1.5 text-sm text-default"
          >
            <Smartphone className="h-3 w-3 text-muted" />
            {id}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove ${id}`}
              disabled={saving}
              onClick={() => void save(apps.filter((x) => x !== id))}
              className="rounded-full text-muted hover:bg-interactive-hover hover:text-error"
            >
              <X className="size-3" />
            </Button>
          </span>
        ))}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
          className="flex min-w-0 flex-1 items-center gap-2 sm:flex-none"
        >
          <input
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setError(null);
            }}
            placeholder="com.acme.app"
            aria-label="Bundle ID or package name"
            autoCapitalize="off"
            spellCheck={false}
            disabled={saving}
            className="h-8 min-w-0 flex-1 rounded-md border border-interactive px-3 text-sm text-emphasis placeholder:text-muted focus-ring disabled:cursor-not-allowed disabled:border-default disabled:bg-elevated disabled:text-muted sm:w-56 sm:flex-none"
          />
          <button
            type="submit"
            disabled={saving || !input.trim()}
            className="flex h-8 items-center gap-1.5 rounded-md border border-interactive px-3 text-sm text-default focus-ring enabled:hover:bg-interactive-hover enabled:hover:text-emphasis disabled:cursor-not-allowed disabled:border-default disabled:bg-elevated disabled:text-muted disabled:opacity-60"
          >
            <Plus className="h-3.5 w-3.5" /> Add
          </button>
        </form>
      </div>
      {error && <StatusBanner className="mt-2.5 text-xs">{error}</StatusBanner>}
    </div>
  );
}
