import { useEffect, useRef, useState } from "react";
import { Globe, Plus, X } from "lucide-react";

import { FormField } from "./ui/form-field";
import { api, isAuthRedirect } from "../lib/api";
import { StatusBanner } from "./ui/status-banner";
import { LOCALHOST_ORIGIN, normalizeOrigin } from "../lib/utils";
import { InlineConfirm } from "./InlineConfirm";
import { Button } from "./ui/button";

/** Strip the scheme for display - the chip reads "app.example.com", the
 *  stored value stays a full origin ("https://app.example.com"). */
function display(origin: string): string {
  return origin.replace(/^https:\/\//, "");
}

export function DomainsEditor({
  projectId,
  origins,
  onChange,
}: {
  projectId: string;
  origins: string[];
  onChange: (next: string[]) => void;
}) {
  const [input, setInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [domainError, setDomainError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const removed = useRef(false);
  const hasLocalhost = origins.includes(LOCALHOST_ORIGIN);
  const visibleOrigins = origins.filter((o) => o !== LOCALHOST_ORIGIN);
  const activeRemove = pendingRemove && visibleOrigins.includes(pendingRemove) ? pendingRemove : null;
  const removingLastDomain = activeRemove !== null && visibleOrigins.length === 1;

  // A removed domain takes its button with it, so the focus goes to the field
  // beside it, once that is no longer disabled.
  useEffect(() => {
    if (saving || !removed.current) return;
    removed.current = false;
    if (document.activeElement === document.body) inputRef.current?.focus();
  }, [saving]);

  async function save(next: string[], onSuccess?: () => void) {
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateProject(projectId, { allowedOrigins: next });
      onChange(updated.allowedOrigins);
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
    const origin = normalizeOrigin(input);
    if (!origin) {
      setDomainError("Enter a domain like myapp.com, *.myapp.com, or http://localhost:3000");
      return;
    }
    if (origins.includes(origin)) {
      setInput("");
      return;
    }
    void save([...origins, origin], () => setInput(""));
  }

  /** The list without `origin`. Localhost goes with the last domain: alone it
   *  would lock the project to localhost, not open it to any site. */
  function remove(origin: string): string[] {
    const next = origins.filter((x) => x !== origin);
    return next.some((x) => x !== LOCALHOST_ORIGIN) ? next : [];
  }

  async function handleConfirmRemove() {
    if (!activeRemove || saving) return;
    setSaving(true);
    setRemoving(true);
    setRemoveError(null);
    try {
      const updated = await api.updateProject(projectId, { allowedOrigins: remove(activeRemove) });
      removed.current = true;
      setPendingRemove(null);
      onChange(updated.allowedOrigins);
    } catch (e) {
      if (!isAuthRedirect(e)) setRemoveError((e as Error).message);
    } finally {
      setSaving(false);
      setRemoving(false);
    }
  }

  function toggleLocalhost(checked: boolean) {
    const next = checked
      ? origins.includes(LOCALHOST_ORIGIN)
        ? origins
        : [...origins, LOCALHOST_ORIGIN]
      : origins.filter((x) => x !== LOCALHOST_ORIGIN);
    void save(next);
  }

  return (
    <div>
      {origins.length === 0 && (
        <p className="mb-3 text-sm text-default">
          Feedback is accepted from any site. Add your app's domain to lock it down.
        </p>
      )}
      <FormField label="Allowed domain" hideLabel error={domainError} errorClassName="mt-2.5 text-xs text-error">
        {(control) => (
          <>
            <div className="flex flex-wrap items-center gap-1.5">
              {visibleOrigins.map((o) => (
                <span
                  key={o}
                  className="flex h-8 items-center gap-1.5 rounded-md bg-interactive-hover pl-3 pr-1.5 text-sm text-default"
                >
                  <Globe className="h-3 w-3 text-muted" />
                  {display(o)}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${display(o)}`}
                    disabled={saving}
                    onClick={() => {
                      setRemoveError(null);
                      setPendingRemove(o);
                    }}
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
                  {...control}
                  ref={inputRef}
                  value={input}
                  onChange={(e) => {
                    setInput(e.target.value);
                    setDomainError(null);
                    setError(null);
                  }}
                  placeholder="myapp.com or *.myapp.com"
                  disabled={saving}
                  className="h-8 min-w-0 flex-1 rounded-md border border-interactive px-3 text-sm text-emphasis placeholder:text-muted focus-ring aria-invalid:border-error disabled:cursor-not-allowed disabled:border-default disabled:bg-elevated disabled:text-muted sm:w-56 sm:flex-none"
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
            {activeRemove && (
              <div className="mt-3">
                <InlineConfirm
                  key={activeRemove}
                  message={
                    removingLastDomain
                      ? `Remove ${display(activeRemove)}? This is the last allowed domain, so ${hasLocalhost ? "Allow localhost will also clear and " : ""}feedback will be accepted from any site.`
                      : `Remove ${display(activeRemove)}? Widget reports from it will be blocked, unless another entry covers it.`
                  }
                  confirmLabel="Remove domain"
                  busyLabel="Removing…"
                  busy={removing}
                  blocked={saving}
                  error={removeError}
                  onConfirm={() => void handleConfirmRemove()}
                  onCancel={() => {
                    setPendingRemove(null);
                    setRemoveError(null);
                  }}
                />
              </div>
            )}
            {/* Only beside a domain: with no list every site, localhost too, can send. */}
            {(visibleOrigins.length > 0 || hasLocalhost) && (
              <label className="mt-4 flex cursor-pointer items-start gap-2.5 select-none">
                <input
                  type="checkbox"
                  checked={hasLocalhost}
                  disabled={saving}
                  onChange={(e) => toggleLocalhost(e.target.checked)}
                  className="mt-0.5 size-4 accent-[var(--bg-brand)]"
                />
                <span className="flex flex-col gap-0.5">
                  <span className="text-sm text-emphasis">Allow localhost</span>
                  <span className="text-xs text-muted">
                    Also takes reports from http://localhost and 127.0.0.1 on any port, for local testing.
                  </span>
                </span>
              </label>
            )}
          </>
        )}
      </FormField>
      {error && <StatusBanner className="mt-2.5 text-xs">{error}</StatusBanner>}
    </div>
  );
}
