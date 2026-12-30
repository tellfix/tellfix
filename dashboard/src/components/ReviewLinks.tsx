import { useEffect, useId, useState } from "react";
import type { CreatedReviewLink, ReviewLink, ReviewLinks as ReviewLinksState } from "@tellfix/shared";

import { useConfirm } from "./confirm-context";
import { CopyButton } from "./CopyButton";
import { Checkbox } from "./DestinationControls";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { FormField } from "./ui/form-field";
import { Input } from "./ui/input";
import { LoadError } from "./ui/load-error";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";
import { StatusBanner } from "./ui/status-banner";
import { api, isAuthRedirect } from "../lib/api";
import {
  DEFAULT_REVIEW_EXPIRY,
  defaultReviewPage,
  REVIEW_EXPIRY_OPTIONS,
  REVIEW_STATUS_LABELS,
  reviewLinkDetail,
  reviewLinkStatus,
  reviewLinkUrl,
  showWildcardHint,
} from "../lib/review-links";
import { expiresInDays } from "../lib/tokens";

const SELECT_CLASS = "h-10 w-full rounded-lg border border-interactive px-3 text-sm text-emphasis sm:w-36";

/** Expired in red, as expired tokens and invites are; revoked keeps its
 *  stronger text so it doesn't read as active. */
const BADGE_VARIANTS = { active: "default", expired: "error", revoked: "strong" } as const;

/** The link just made, with its secret: shown this once, on the page the
 *  admin picks. */
function NewLinkShown({ link, allowedOrigins }: { link: CreatedReviewLink; allowedOrigins: string[] }) {
  const [page, setPage] = useState(() => defaultReviewPage(allowedOrigins));
  const url = reviewLinkUrl(page, link.token);
  const wildcardHint = !url && showWildcardHint(page, allowedOrigins);
  return (
    <div className="mt-3 space-y-2">
      <StatusBanner variant="status" className="text-sm">
        Copy the link for {link.name} now. It is not shown again. Anyone who opens it reports as {link.name}, so send it
        to them only.
      </StatusBanner>
      <FormField
        label="Page the link opens"
        labelClassName="mb-1 text-xs text-muted"
        hint={wildcardHint ? "Wildcard origins like *.myapp.com cannot be used directly." : undefined}
      >
        {(control) => (
          <Input
            {...control}
            value={page}
            onChange={(e) => setPage(e.target.value)}
            placeholder="https://staging.client.com/"
            aria-label="Page the link opens"
          />
        )}
      </FormField>
      <div className="flex items-center justify-between gap-3 rounded-lg bg-interactive-hover px-3 py-2">
        <code
          className={`truncate text-xs ${url ? "text-default" : "text-muted"}`}
          title={url ?? "Enter a concrete http:// or https:// page URL above to build the link."}
          aria-label="New review link"
        >
          {url ?? "Enter a concrete http:// or https:// page URL above to build the link."}
        </code>
        {url && <CopyButton text={url} label="Copy link" />}
      </div>
    </div>
  );
}

function NewLink({
  projectId,
  allowedOrigins,
  onCreated,
}: {
  projectId: string;
  allowedOrigins: string[];
  onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [expiry, setExpiry] = useState<string>(DEFAULT_REVIEW_EXPIRY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedReviewLink | null>(null);
  const errorId = useId();

  async function create(e: React.SubmitEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      setCreated(
        await api.createReviewLink(projectId, {
          name: name.trim(),
          email: email.trim() || null,
          expiresInDays: expiresInDays(expiry),
        }),
      );
      setName("");
      setEmail("");
      onCreated();
    } catch (err) {
      if (!isAuthRedirect(err)) setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      <form onSubmit={create} className="space-y-2">
        <div className="flex flex-col gap-2 sm:flex-row">
          <FormField
            label="Reviewer name"
            labelClassName="mb-1 text-xs text-muted"
            invalid={Boolean(error)}
            describedBy={error ? errorId : undefined}
            className="min-w-0 flex-1"
          >
            {(control) => (
              <Input
                {...control}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setError(null);
                }}
                placeholder="Who it's for - e.g. Dana at Client Co"
                maxLength={100}
                disabled={busy}
                aria-label="Reviewer name"
              />
            )}
          </FormField>
          <FormField
            label="Reviewer email (optional)"
            labelClassName="mb-1 text-xs text-muted"
            invalid={Boolean(error)}
            describedBy={error ? errorId : undefined}
            className="min-w-0 flex-1"
          >
            {(control) => (
              <Input
                {...control}
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setError(null);
                }}
                placeholder="dana@client.com"
                maxLength={254}
                disabled={busy}
                aria-label="Reviewer email"
              />
            )}
          </FormField>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-end">
          <FormField label="Expires" labelClassName="mb-1 text-xs text-muted" describedBy={error ? errorId : undefined}>
            {(control, ids) => (
              <Select
                {...control}
                aria-labelledby={ids.labelId}
                value={expiry}
                onValueChange={(next) => {
                  setExpiry(next);
                  setError(null);
                }}
                disabled={busy}
                align="end"
                className={SELECT_CLASS}
                options={REVIEW_EXPIRY_OPTIONS}
              />
            )}
          </FormField>
          <Button type="submit" disabled={busy || !name.trim()}>
            {busy ? "Creating…" : "Create link"}
          </Button>
        </div>
      </form>
      {error && (
        <StatusBanner id={errorId} className="mt-2 text-xs">
          {error}
        </StatusBanner>
      )}
      {created && <NewLinkShown key={created.id} link={created} allowedOrigins={allowedOrigins} />}
    </div>
  );
}

/**
 * A project's review links, in its settings: a link per person outside the
 * team who sends reports (an agency's client, a tester), and whether the
 * widget is for them only. Admins make and revoke links; members see them.
 */
export function ReviewLinks({
  projectId,
  allowedOrigins,
  admin,
}: {
  projectId: string;
  allowedOrigins: string[];
  admin: boolean;
}) {
  const confirm = useConfirm();
  const [state, setState] = useState<ReviewLinksState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api
      .listReviewLinks(projectId)
      .then((next) => {
        if (cancelled) return;
        setState(next);
        setError(null);
      })
      .catch((e: Error) => {
        if (!cancelled && !isAuthRedirect(e)) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, reload]);

  async function act(id: string, run: () => Promise<void>) {
    setBusy(id);
    setActionError(null);
    try {
      await run();
      setReload((n) => n + 1);
    } catch (err) {
      if (!isAuthRedirect(err)) setActionError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  /** Counted when asked, so a link that expired since the last render counts
   *  as gone. */
  const countActive = () => state?.links.filter((link) => reviewLinkStatus(link) === "active").length ?? 0;

  function revoke(link: ReviewLink) {
    const isLastActive = Boolean(state?.required) && reviewLinkStatus(link) === "active" && countActive() === 1;
    const description = isLastActive
      ? "No active review links will remain, so the widget will be hidden for all visitors and all reports will be refused until you create a new link."
      : "It stops working at once.";
    void confirm({
      title: `Revoke ${link.name}'s link?`,
      description,
      confirmLabel: "Revoke link",
      busyLabel: "Revoking…",
      tone: "destructive",
      onConfirm: async () => {
        setActionError(null);
        await api.revokeReviewLink(projectId, link.id);
        setReload((n) => n + 1);
      },
    });
  }

  /** Ticks at once, and goes back if the backend refuses. */
  function setRequired(required: boolean) {
    if (required && countActive() === 0) {
      void confirm({
        title: "Enable link-only mode?",
        description:
          "No active review links exist. Turning this on hides the widget for all visitors and refuses all reports until you create a link.",
        confirmLabel: "Enable link-only mode",
        busyLabel: "Enabling…",
        tone: "destructive",
        onConfirm: async () => {
          setActionError(null);
          await api.setReviewLinksRequired(projectId, true);
          setState((s) => s && { ...s, required: true });
          setReload((n) => n + 1);
        },
      });
      return;
    }
    setState((s) => s && { ...s, required });
    void act("required", async () => {
      try {
        await api.setReviewLinksRequired(projectId, required);
      } catch (err) {
        setState((s) => s && { ...s, required: !required });
        throw err;
      }
    });
  }

  const retry = () => {
    setError(null);
    setReload((n) => n + 1);
  };

  // Only before anything has loaded: once it has, a failed reload must not
  // take the new link's one-time secret off the page with it.
  if (error && !state) {
    return (
      <div className="rounded-xl bg-elevated px-4 py-3">
        <LoadError variant="inline" compact message={error} onRetry={retry} />
      </div>
    );
  }
  if (!state) {
    return (
      <div className="rounded-xl bg-elevated p-4">
        <Loading />
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      {admin && (
        <NewLink projectId={projectId} allowedOrigins={allowedOrigins} onCreated={() => setReload((n) => n + 1)} />
      )}

      {error && <LoadError variant="inline" compact message={error} onRetry={retry} />}
      <div className="rounded-xl bg-elevated">
        {state.links.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted">No review links yet.</p>
        ) : (
          <ul>
            {state.links.map((link) => {
              const status = reviewLinkStatus(link);
              return (
                <li key={link.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-emphasis" title={link.name}>
                      {link.name}
                    </span>
                    <span className="block truncate text-xs text-muted" title={reviewLinkDetail(link)}>
                      {reviewLinkDetail(link)}
                    </span>
                  </span>
                  <Badge variant={BADGE_VARIANTS[status]}>{REVIEW_STATUS_LABELS[status]}</Badge>
                  {admin && status !== "revoked" && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy !== null}
                      className="text-error hover:text-error"
                      aria-label={`Revoke ${link.name}`}
                      onClick={() => revoke(link)}
                    >
                      Revoke
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="rounded-xl bg-elevated px-4 py-3.5">
        <Checkbox
          checked={state.required}
          onChange={setRequired}
          disabled={!admin || busy !== null}
          description="Everyone else sees no widget, and reports without a working link are refused."
          descriptionClassName="mt-1 pl-6 text-xs text-muted"
        >
          Show the widget only to visitors with a review link
        </Checkbox>
        {state.required && countActive() === 0 && (
          <StatusBanner className="mt-3 text-xs">
            No active review links exist. The widget is currently hidden for all visitors and all reports will be
            refused.{admin && " Create a link above or turn off link-only mode."}
          </StatusBanner>
        )}
      </div>
      {actionError && <StatusBanner className="text-xs">{actionError}</StatusBanner>}
    </div>
  );
}
