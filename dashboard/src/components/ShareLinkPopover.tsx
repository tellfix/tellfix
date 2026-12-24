import { useEffect, useRef, useState } from "react";
import { Check, ExternalLink, Link2 } from "lucide-react";
import type { IssueShare } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { cachedShareUrl, rememberShare } from "../lib/ai-handoff";
import { useFlash } from "../lib/flash";
import { useConfirm } from "./confirm-context";
import { InlineConfirm } from "./InlineConfirm";
import { Button } from "./ui/button";
import { InlineRetryError } from "./ui/inline-retry-error";
import { useLiveAnnouncer } from "./ui/live-announcer-context";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Select } from "./ui/select";

const EXPIRY_OPTIONS = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "never", label: "Never" },
] as const;

const DEFAULT_EXPIRY = "30";

function expiryToDays(value: string): number | null {
  if (value === "never") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : 30;
}

function expiryOptionFor(share: IssueShare): string {
  if (!share.expiresAt) return "never";
  const ms = new Date(share.expiresAt).getTime() - Date.now();
  const days = Math.max(1, Math.round(ms / (24 * 60 * 60_000)));
  if (days <= 10) return "7";
  if (days <= 45) return "30";
  return "90";
}

function formatExpiry(expiresAt: string | undefined): string {
  if (!expiresAt) return "Does not expire";
  return `Expires ${new Date(expiresAt).toLocaleDateString()}`;
}

export function ShareLinkPopover({ issueId }: { issueId: string }) {
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [share, setShare] = useState<IssueShare | null>(null);
  const [url, setUrl] = useState<string | null>(() => cachedShareUrl(issueId));
  const [includeReporter, setIncludeReporter] = useState(false);
  const [allowGuestComments, setAllowGuestComments] = useState(false);
  const [expiry, setExpiry] = useState<string>(DEFAULT_EXPIRY);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [replaceError, setReplaceError] = useState<string | null>(null);
  // Which opening of the popover this is: an answer to an earlier one has no strip to show in.
  const opening = useRef(0);
  const popoverRef = useRef<HTMLDivElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  const replaced = useRef(false);
  const [copied, flashCopied] = useFlash(1500);
  const { announce } = useLiveAnnouncer();

  // Load the share's state each time the popover opens: a teammate may have
  // revoked or replaced the link, or it may have expired, since last time.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api
      .getIssueShare(issueId)
      .then(({ share: current }) => {
        if (cancelled) return;
        setLoadError(null);
        setError(null);
        setShare(current);
        setLoaded(true);
        setUrl(rememberShare(issueId, current));
        setIncludeReporter(current?.includeReporter ?? false);
        setAllowGuestComments(current?.allowGuestComments ?? false);
        setExpiry(current ? expiryOptionFor(current) : DEFAULT_EXPIRY);
      })
      .catch((err: Error) => {
        if (!cancelled && !isAuthRedirect(err)) {
          setLoadError(err.message);
          setLoaded(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, issueId, loadAttempt]);

  /** Retry goes away as it is pressed; keep focus inside the popover. */
  function retryLoad() {
    popoverRef.current?.focus();
    setLoadError(null);
    setLoadAttempt((n) => n + 1);
  }

  // The question went with the link it replaced; the new link takes the focus.
  useEffect(() => {
    if (!replaced.current || !url) return;
    replaced.current = false;
    if (document.activeElement === document.body) urlRef.current?.focus();
  }, [url]);

  function handleOpenChange(next: boolean) {
    opening.current += 1;
    if (next) {
      setLoaded(false);
      setLoadError(null);
      setError(null);
    }
    setConfirmReplace(false);
    setReplaceError(null);
    setOpen(next);
  }

  async function copyUrl() {
    const link = cachedShareUrl(issueId);
    if (!link) {
      setUrl(null);
      setError("This link is no longer available. Create a new link to share this report.");
      return;
    }
    try {
      await navigator.clipboard.writeText(link);
      setError(null);
      flashCopied();
      announce("Link copied to clipboard", "polite");
    } catch {
      setError("Couldn't copy to the clipboard. Select and copy the link manually.");
    }
  }

  async function handleCreate() {
    setBusy(true);
    setError(null);
    try {
      const { share: created } = await api.createIssueShare(issueId, {
        includeReporter,
        allowGuestComments,
        expiresInDays: expiryToDays(expiry),
      });
      setShare(created);
      setUrl(rememberShare(issueId, created));
      setLoaded(true);
      void copyUrl();
    } catch (err) {
      if (!isAuthRedirect(err)) setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleReplace() {
    if (busy) return;
    const asked = opening.current;
    setBusy(true);
    setReplacing(true);
    setReplaceError(null);
    try {
      const { share: created } = await api.createIssueShare(issueId, {
        includeReporter,
        allowGuestComments,
        expiresInDays: expiryToDays(expiry),
      });
      replaced.current = asked === opening.current;
      setShare(created);
      setUrl(rememberShare(issueId, created));
      setLoaded(true);
      setConfirmReplace(false);
      void copyUrl();
    } catch (err) {
      if (!isAuthRedirect(err)) (asked === opening.current ? setReplaceError : setError)((err as Error).message);
    } finally {
      setBusy(false);
      setReplacing(false);
    }
  }

  async function handleToggleReporter() {
    const next = !includeReporter;
    setIncludeReporter(next);
    if (!share) return;
    setBusy(true);
    setError(null);
    try {
      const { share: updated } = await api.updateIssueShare(issueId, { includeReporter: next });
      setShare(updated);
      setUrl(rememberShare(issueId, updated));
      setIncludeReporter(updated.includeReporter);
    } catch (err) {
      setIncludeReporter(!next);
      if (!isAuthRedirect(err)) setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleGuestComments() {
    const next = !allowGuestComments;
    setAllowGuestComments(next);
    if (!share) return;
    setBusy(true);
    setError(null);
    try {
      const { share: updated } = await api.updateIssueShare(issueId, { allowGuestComments: next });
      setShare(updated);
      setUrl(rememberShare(issueId, updated));
      setAllowGuestComments(updated.allowGuestComments);
    } catch (err) {
      setAllowGuestComments(!next);
      if (!isAuthRedirect(err)) setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleExpiryChange(next: string) {
    const prev = expiry;
    setExpiry(next);
    if (!share) return;
    setBusy(true);
    setError(null);
    try {
      const { share: updated } = await api.updateIssueShare(issueId, { expiresInDays: expiryToDays(next) });
      setShare(updated);
      setUrl(rememberShare(issueId, updated));
    } catch (err) {
      setExpiry(prev);
      if (!isAuthRedirect(err)) setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function handleRevoke() {
    if (busy) return;
    void confirm({
      title: "Revoke guest share link?",
      description:
        "All previously shared URLs for this report will stop working immediately. Creating a new link later generates a different URL.",
      confirmLabel: "Revoke link",
      busyLabel: "Revoking…",
      tone: "destructive",
      onConfirm: async () => {
        await api.revokeIssueShare(issueId);
        setShare(null);
        setUrl(null);
        setConfirmReplace(false);
        setReplaceError(null);
        rememberShare(issueId, null);
        setIncludeReporter(false);
        setAllowGuestComments(false);
        setExpiry(DEFAULT_EXPIRY);
        setError(null);
      },
    });
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="secondary">
          <Link2 className="size-3.5" />
          Share
        </Button>
      </PopoverTrigger>

      <PopoverContent
        ref={popoverRef}
        align="end"
        sideOffset={8}
        aria-label="Guest share link"
        onEscapeKeyDown={(e) => {
          // The question goes first, then the popover.
          if (confirmReplace) {
            e.preventDefault();
            if (!replacing) setConfirmReplace(false);
          } else if (document.querySelector('[data-confirm-dialog="true"]')) {
            e.preventDefault();
          }
        }}
        onInteractOutside={(e) => {
          // The click that dismisses the question above belongs to it. Asked of
          // the target: by now the dialog has gone from the page.
          if ((e.target as Element | null)?.closest('[data-confirm-dialog="true"]')) e.preventDefault();
        }}
        className="z-40 w-80"
      >
        <div className="space-y-4">
          <div className="space-y-1">
            <h3 className="text-sm font-bold text-emphasis">Guest share link</h3>
            <p className="text-xs text-muted">Anyone with this link can view this report without signing in.</p>
          </div>

          {!loaded ? (
            loadError ? (
              <InlineRetryError message={loadError} onRetry={retryLoad} />
            ) : (
              <p className="text-xs text-muted">Loading…</p>
            )
          ) : share ? (
            <div className="space-y-1.5">
              {url ? (
                <div className="flex items-center gap-1.5">
                  <input
                    ref={urlRef}
                    type="text"
                    readOnly
                    value={url}
                    aria-label="Guest share link URL"
                    onFocus={(e) => e.currentTarget.select()}
                    className="h-8 min-w-0 flex-1 rounded-md border border-default bg-background px-2.5 text-xs text-emphasis focus-ring"
                  />
                  <Button size="sm" onClick={() => void copyUrl()}>
                    {copied ? (
                      <>
                        <Check className="size-3.5" />
                        Copied
                      </>
                    ) : (
                      "Copy link"
                    )}
                  </Button>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 rounded-md border border-default bg-background px-2.5 py-1.5">
                    <span className="truncate text-xs text-muted" title="Active link (hidden after creation)">
                      Active link (hidden after creation)
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => {
                        setReplaceError(null);
                        setConfirmReplace(true);
                      }}
                    >
                      New link
                    </Button>
                  </div>
                  {confirmReplace && (
                    <InlineConfirm
                      message="Creating a new link revokes the existing active share link immediately. Anyone using the old URL will lose access."
                      confirmLabel="Replace link"
                      busyLabel="Replacing…"
                      busy={replacing}
                      blocked={busy}
                      error={replaceError}
                      onConfirm={() => void handleReplace()}
                      onCancel={() => {
                        setConfirmReplace(false);
                        setReplaceError(null);
                      }}
                    />
                  )}
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-muted">{formatExpiry(share.expiresAt)}</p>
                {url && (
                  <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-emphasis hover:underline underline-offset-4"
                  >
                    Preview
                    <ExternalLink className="size-3" aria-hidden />
                  </a>
                )}
              </div>
            </div>
          ) : (
            <Button size="sm" className="w-full" disabled={busy} onClick={() => void handleCreate()}>
              {busy ? "Creating…" : "Create link"}
            </Button>
          )}

          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs text-emphasis">Include reporter details</p>
              <p className="text-xs text-muted">
                Their identity, custom fields, and request headers and bodies. Hidden by default.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="Include reporter details"
              aria-checked={includeReporter}
              disabled={busy || !loaded}
              onClick={() => void handleToggleReporter()}
              className={`flex h-5 w-9 shrink-0 items-center rounded-md border border-default p-0.5 focus-ring disabled:opacity-50 ${
                includeReporter ? "justify-end bg-brand" : "justify-start bg-background"
              }`}
            >
              <span
                aria-hidden
                className={`size-3.5 rounded ${includeReporter ? "bg-background" : "bg-interactive-hover"}`}
              />
            </button>
          </div>

          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs text-emphasis">Allow guest comments</p>
              <p className="text-xs text-muted">
                Let anyone with this link read public replies and post comments. Off by default.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="Allow guest comments"
              aria-checked={allowGuestComments}
              disabled={busy || !loaded}
              onClick={() => void handleToggleGuestComments()}
              className={`flex h-5 w-9 shrink-0 items-center rounded-md border border-default p-0.5 focus-ring disabled:opacity-50 ${
                allowGuestComments ? "justify-end bg-brand" : "justify-start bg-background"
              }`}
            >
              <span
                aria-hidden
                className={`size-3.5 rounded ${allowGuestComments ? "bg-background" : "bg-interactive-hover"}`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-muted">Link expires</span>
            <Select
              value={expiry}
              onValueChange={(v) => void handleExpiryChange(v)}
              disabled={busy || !loaded}
              aria-label="Link expires"
              align="end"
              className="h-8 w-28 rounded-md border border-default bg-background px-2.5 text-xs text-emphasis focus-ring"
              options={[...EXPIRY_OPTIONS]}
            />
          </div>

          {error && (
            <p role="alert" className="text-xs text-error">
              {error}
            </p>
          )}

          {loaded && share && (
            <div className="pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={handleRevoke}
                className="rounded-sm text-xs text-error focus-ring hover:underline underline-offset-4 disabled:opacity-50"
              >
                Revoke link
              </button>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
