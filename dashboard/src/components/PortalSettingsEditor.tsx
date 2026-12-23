import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ExternalLink } from "lucide-react";
import type { Project } from "@tellfix/shared";

import { ApiError, api, isAuthRedirect } from "../lib/api";
import { saveLabel, useSaveFeedback, type SaveFeedback } from "../lib/use-save-feedback";
import { savedFields, type ProjectChange } from "../lib/useProject";
import { CopyButton } from "./CopyButton";
import { InlineConfirm } from "./InlineConfirm";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

// The backend's rule (backend/src/store/portal-slug.ts).
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]$/;
const SLUG_MAX = 50;
const SLUG_RULE =
  "A slug is 2 to 50 lowercase letters, numbers or hyphens, starting and ending with a letter or number.";

function suggestSlug(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX)
    .replace(/-+$/g, "");
  return cleaned.length >= 2 ? cleaned : "";
}

function portalUrlFor(slug: string): string {
  const path = `/p/${encodeURIComponent(slug)}/features`;
  if (typeof window === "undefined") return path;
  return `${window.location.origin}${path}`;
}

function formatError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.body.code === "portal_slug_taken") return "That portal slug is already in use by another project.";
    if (err.body.code === "portal_slug_required") return "Choose a portal slug before enabling the public portal.";
  }
  return err instanceof Error ? err.message : String(err);
}

function ToggleRow({
  label,
  description,
  checked,
  disabled,
  busy,
  status,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  /** Refuses a change without `disabled`, which would drop keyboard focus. */
  busy: boolean;
  status: string | null;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <div className="flex items-baseline gap-2">
          <p className="text-sm text-emphasis">{label}</p>
          {status && <span className="text-xs text-default">{status}</span>}
        </div>
        <p className="mt-0.5 text-xs text-muted">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        aria-disabled={busy || undefined}
        onClick={() => !busy && onChange(!checked)}
        className={`flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 focus-ring disabled:opacity-50 aria-disabled:opacity-50 ${
          checked ? "justify-end bg-brand" : "justify-start bg-interactive-hover"
        }`}
      >
        <span aria-hidden className={`block h-4 w-4 rounded-full ${checked ? "bg-background" : "bg-elevated"}`} />
      </button>
    </div>
  );
}

function publicCountSummary(count: number, portalEnabled: boolean): string {
  if (count === 0) {
    return portalEnabled
      ? "No features marked public yet; guests see an empty portal"
      : "No features marked public yet";
  }
  const noun = count === 1 ? "feature" : "features";
  return portalEnabled ? `${count} ${noun} published on portal` : `${count} ${noun} staged for portal`;
}

/** Per-project opt-in public voting portal & roadmap settings editor. */
export function PortalSettingsEditor({
  project,
  admin,
  onChange,
}: {
  project: Project;
  admin: boolean;
  onChange: (changed: ProjectChange) => void;
}) {
  const [slug, setSlug] = useState(project.portalSlug ?? suggestSlug(project.name));
  const [prevProjectSlug, setPrevProjectSlug] = useState(project.portalSlug);
  if (prevProjectSlug !== project.portalSlug) {
    setPrevProjectSlug(project.portalSlug);
    setSlug(project.portalSlug ?? suggestSlug(project.name));
  }

  const [confirmSlug, setConfirmSlug] = useState<string | null>(null);
  const [publicCount, setPublicCount] = useState<number | null>(null);

  const enabledFeedback = useSaveFeedback();
  const slugFeedback = useSaveFeedback();
  const declinedFeedback = useSaveFeedback();

  const anyPending = enabledFeedback.pending || slugFeedback.pending || declinedFeedback.pending;
  const normalizedDraft = slug.trim().toLowerCase();
  const slugDirty = normalizedDraft !== (project.portalSlug ?? "");
  const activeUrl = project.portalEnabled && project.portalSlug ? portalUrlFor(project.portalSlug) : null;

  useEffect(() => {
    let cancelled = false;
    api
      .listFeatures(project.id)
      .then((features) => {
        if (!cancelled) setPublicCount(features.filter((f) => f.isPublic).length);
      })
      .catch(() => {
        if (!cancelled) setPublicCount(null);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id]);

  async function patch(
    feedback: SaveFeedback,
    body: { portalEnabled?: boolean; portalSlug?: string | null; portalShowDeclined?: boolean },
    onSuccess?: (updated: Project) => void,
  ): Promise<boolean> {
    if (anyPending) return false;
    const updated = await feedback.run(async () => {
      try {
        const result = await api.updateProject(project.id, body);
        onChange(savedFields(result, body));
        if (body.portalSlug !== undefined) {
          setSlug(result.portalSlug ?? "");
        }
        onSuccess?.(result);
        return result;
      } catch (err) {
        if (isAuthRedirect(err)) throw err;
        throw new Error(formatError(err), { cause: err });
      }
    });
    return updated !== undefined;
  }

  function toggleEnabled(next: boolean) {
    setConfirmSlug(null);
    slugFeedback.clear();
    if (!next) {
      void patch(enabledFeedback, { portalEnabled: false });
      return;
    }
    const candidate = normalizedDraft || project.portalSlug || "";
    if (!candidate) {
      enabledFeedback.fail("Choose a portal slug before enabling the public portal.");
      return;
    }
    if (!SLUG_PATTERN.test(candidate)) {
      enabledFeedback.fail(SLUG_RULE);
      return;
    }
    void patch(enabledFeedback, { portalEnabled: true, portalSlug: candidate });
  }

  function saveSlug(e: React.SubmitEvent) {
    e.preventDefault();
    if (anyPending || !slugDirty) return;
    enabledFeedback.clear();
    declinedFeedback.clear();
    if (!normalizedDraft) {
      if (project.portalEnabled) {
        slugFeedback.fail("Disable the public portal before clearing its slug.");
        return;
      }
      setConfirmSlug(null);
      void patch(slugFeedback, { portalSlug: null });
      return;
    }
    if (!SLUG_PATTERN.test(normalizedDraft)) {
      slugFeedback.fail(SLUG_RULE);
      return;
    }
    if (project.portalEnabled && project.portalSlug && normalizedDraft !== project.portalSlug) {
      slugFeedback.clear();
      setConfirmSlug(normalizedDraft);
      return;
    }
    setConfirmSlug(null);
    void patch(slugFeedback, { portalSlug: normalizedDraft });
  }

  async function confirmLiveSlugChange() {
    if (!confirmSlug) return;
    const saved = await patch(slugFeedback, { portalSlug: confirmSlug });
    if (saved) setConfirmSlug(null);
  }

  const topError = enabledFeedback.error ?? (confirmSlug ? null : slugFeedback.error) ?? declinedFeedback.error;

  return (
    <div className="space-y-5 rounded-xl bg-elevated p-5">
      <ToggleRow
        label="Enable public voting portal"
        description="Publish a guest-accessible roadmap and upvote board for features you mark public."
        checked={project.portalEnabled}
        disabled={!admin}
        busy={anyPending}
        status={enabledFeedback.pending ? "Saving…" : enabledFeedback.saved}
        onChange={toggleEnabled}
      />

      <form onSubmit={saveSlug}>
        <label className="block text-sm text-emphasis" htmlFor={`portal-slug-${project.id}`}>
          Portal URL slug
        </label>
        <p className="mt-0.5 text-xs text-muted">
          Guests visit <code>/p/{normalizedDraft || "your-slug"}/features</code>. Only features marked public appear.
        </p>
        <div className="mt-2 flex items-center gap-2">
          <Input
            id={`portal-slug-${project.id}`}
            value={slug}
            disabled={!admin}
            readOnly={anyPending}
            maxLength={SLUG_MAX}
            onChange={(e) => {
              setSlug(e.target.value.toLowerCase());
              setConfirmSlug(null);
              slugFeedback.clear();
              enabledFeedback.clear();
            }}
            placeholder="acme-app"
            className="flex-1"
          />
          {admin && (
            <Button type="submit" variant="outline" size="sm" aria-disabled={anyPending || !slugDirty}>
              {saveLabel(slugFeedback, "Save slug")}
            </Button>
          )}
        </div>
      </form>

      {confirmSlug && project.portalSlug && (
        <InlineConfirm
          message={
            <>
              Changing this slug immediately breaks <code className="text-xs">/p/{project.portalSlug}/features</code>.
              Anyone using the old URL will see a 404 page.
            </>
          }
          confirmLabel="Change slug"
          busyLabel="Saving…"
          busy={slugFeedback.pending}
          blocked={anyPending}
          error={slugFeedback.error}
          onConfirm={() => void confirmLiveSlugChange()}
          onCancel={() => {
            setConfirmSlug(null);
            slugFeedback.clear();
          }}
        />
      )}

      <div className="space-y-2">
        {activeUrl && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-background px-3.5 py-2.5">
            <code className="min-w-0 flex-1 truncate text-xs text-default" title={activeUrl}>
              {activeUrl}
            </code>
            <div className="flex shrink-0 items-center gap-2">
              <CopyButton text={activeUrl} label="Copy link" />
              <a
                href={`/p/${encodeURIComponent(project.portalSlug ?? "")}/features`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs text-emphasis underline underline-offset-4 focus-ring"
              >
                Open <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          </div>
        )}
        <p className="text-xs text-muted">
          {publicCount !== null && <>{publicCountSummary(publicCount, project.portalEnabled)} · </>}
          <Link
            to={`/projects/${project.id}/features`}
            className="text-emphasis underline underline-offset-4 focus-ring"
          >
            Manage public features
          </Link>
        </p>
      </div>

      <ToggleRow
        label="Show declined features on portal"
        description="Off by default so the public roadmap focuses on open and shipped work."
        checked={project.portalShowDeclined}
        disabled={!admin}
        busy={anyPending}
        status={declinedFeedback.pending ? "Saving…" : declinedFeedback.saved}
        onChange={(portalShowDeclined) => void patch(declinedFeedback, { portalShowDeclined })}
      />

      {topError && (
        <p role="alert" className="text-xs text-error">
          {topError}
        </p>
      )}
    </div>
  );
}
