import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { ExternalLink } from "lucide-react";
import type { Feature, Project } from "@tellfix/shared";

import { ApiError, api, isAuthRedirect } from "../lib/api";
import { saveLabel, useSaveFeedback, type SaveFeedback } from "../lib/use-save-feedback";
import { savedFields, type ProjectChange } from "../lib/useProject";
import { CopyButton } from "./CopyButton";
import { InlineConfirm } from "./InlineConfirm";
import { Button } from "./ui/button";
import { FormField } from "./ui/form-field";
import { Input } from "./ui/input";
import { StatusBanner } from "./ui/status-banner";
import { SwitchRow } from "./ui/switch";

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

/** What guests see of the public features. The portal leaves declined ones out
 *  unless the project shows them (backend/src/routes/portal.ts). */
function publicSummary(marked: Feature[], project: Project): string {
  if (marked.length === 0) {
    return project.portalEnabled
      ? "No features marked public yet; guests see an empty portal"
      : "No features marked public yet";
  }
  const count = marked.filter((f) => project.portalShowDeclined || f.status !== "declined").length;
  const hidden = marked.length - count;
  const noun = count === 1 ? "feature" : "features";
  return `${count} ${noun} ${project.portalEnabled ? "published on" : "staged for"} portal${
    hidden > 0 ? `, ${hidden} declined hidden` : ""
  }`;
}

function isSlugApiError(err: unknown): boolean {
  return err instanceof ApiError && (err.body.code === "portal_slug_taken" || err.body.code === "portal_slug_required");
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
  // Where the confirm strip gives the focus back: the field after Enter, else
  // the button, which Safari does not focus on a click.
  const confirmReturnRef = useRef<HTMLElement | null>(null);
  const [publicFeatures, setPublicFeatures] = useState<Feature[] | null>(null);

  const enabledFeedback = useSaveFeedback();
  const slugFeedback = useSaveFeedback();
  const declinedFeedback = useSaveFeedback();
  const submissionsFeedback = useSaveFeedback();
  const commentsFeedback = useSaveFeedback();

  const anyPending =
    enabledFeedback.pending ||
    slugFeedback.pending ||
    declinedFeedback.pending ||
    submissionsFeedback.pending ||
    commentsFeedback.pending;
  const normalizedDraft = slug.trim().toLowerCase();
  const slugDirty = normalizedDraft !== (project.portalSlug ?? "");
  const activeUrl = project.portalEnabled && project.portalSlug ? portalUrlFor(project.portalSlug) : null;

  useEffect(() => {
    let cancelled = false;
    api
      .listFeatures(project.id)
      .then((features) => {
        if (!cancelled) setPublicFeatures(features.filter((f) => f.isPublic));
      })
      .catch(() => {
        if (!cancelled) setPublicFeatures(null);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id]);

  async function patch(
    feedback: SaveFeedback,
    body: {
      portalEnabled?: boolean;
      portalSlug?: string | null;
      portalShowDeclined?: boolean;
      portalAllowSubmissions?: boolean;
      portalAllowComments?: boolean;
    },
    onSuccess?: (updated: Project) => void,
  ): Promise<boolean> {
    if (anyPending) return false;
    if (feedback !== enabledFeedback) enabledFeedback.clear();
    if (feedback !== slugFeedback) slugFeedback.clear();
    if (feedback !== declinedFeedback) declinedFeedback.clear();
    if (feedback !== submissionsFeedback) submissionsFeedback.clear();
    if (feedback !== commentsFeedback) commentsFeedback.clear();
    let routedToSlug = false;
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
        const message = formatError(err);
        if (feedback !== slugFeedback && isSlugApiError(err)) {
          routedToSlug = true;
          slugFeedback.fail(message);
          throw err;
        }
        throw new Error(message, { cause: err });
      }
    });
    if (routedToSlug) feedback.clear();
    return updated !== undefined;
  }

  function toggleEnabled(next: boolean) {
    setConfirmSlug(null);
    slugFeedback.clear();
    declinedFeedback.clear();
    submissionsFeedback.clear();
    commentsFeedback.clear();
    if (!next) {
      void patch(enabledFeedback, { portalEnabled: false });
      return;
    }
    const candidate = normalizedDraft || project.portalSlug || "";
    if (!candidate) {
      enabledFeedback.clear();
      slugFeedback.fail("Choose a portal slug before enabling the public portal.");
      return;
    }
    if (!SLUG_PATTERN.test(candidate)) {
      enabledFeedback.clear();
      slugFeedback.fail(SLUG_RULE);
      return;
    }
    void patch(enabledFeedback, { portalEnabled: true, portalSlug: candidate });
  }

  function saveSlug(e: React.SubmitEvent) {
    e.preventDefault();
    if (anyPending || !slugDirty) return;
    enabledFeedback.clear();
    declinedFeedback.clear();
    submissionsFeedback.clear();
    commentsFeedback.clear();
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
      const focused = document.activeElement;
      confirmReturnRef.current =
        focused instanceof HTMLElement && e.currentTarget.contains(focused)
          ? focused
          : e.currentTarget.querySelector<HTMLElement>('button[type="submit"]');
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

  const slugError = confirmSlug ? null : slugFeedback.error;
  const toggleError =
    enabledFeedback.error ?? declinedFeedback.error ?? submissionsFeedback.error ?? commentsFeedback.error;

  return (
    <div className="space-y-5 rounded-xl bg-elevated p-5">
      <SwitchRow
        label="Enable public voting portal"
        description="Publish a guest-accessible roadmap and upvote board for features you mark public."
        checked={project.portalEnabled}
        disabled={!admin}
        busy={anyPending}
        status={enabledFeedback.pending ? "Saving…" : enabledFeedback.saved}
        onCheckedChange={toggleEnabled}
      />

      <form onSubmit={saveSlug}>
        <FormField
          id={`portal-slug-${project.id}`}
          label="Portal URL slug"
          hint={
            <>
              Guests visit <code>/p/{normalizedDraft || "your-slug"}/features</code>. Only features marked public
              appear.
            </>
          }
          hintAbove
          error={slugError}
        >
          {(control) => (
            <div className="mt-2 flex items-center gap-2">
              <Input
                {...control}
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
          )}
        </FormField>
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
          returnFocusRef={confirmReturnRef}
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
                className="hit-target-y inline-flex items-center gap-1 text-xs text-emphasis underline underline-offset-4 focus-ring"
              >
                Open <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          </div>
        )}
        <p className="text-xs text-muted">
          {publicFeatures && <>{publicSummary(publicFeatures, project)} · </>}
          <Link
            to={`/projects/${project.id}/features`}
            className="text-emphasis underline underline-offset-4 focus-ring"
          >
            Manage public features
          </Link>
        </p>
      </div>

      <SwitchRow
        label="Show declined features on portal"
        description="Off by default so the public roadmap focuses on open and shipped work."
        checked={project.portalShowDeclined}
        disabled={!admin}
        busy={anyPending}
        status={declinedFeedback.pending ? "Saving…" : declinedFeedback.saved}
        onCheckedChange={(portalShowDeclined) => void patch(declinedFeedback, { portalShowDeclined })}
      />

      <SwitchRow
        label="Allow guest idea submissions"
        description="Let visitors suggest new ideas on the public portal. Submissions stay in your private triage queue until an admin publishes them."
        checked={project.portalAllowSubmissions}
        disabled={!admin}
        busy={anyPending}
        status={submissionsFeedback.pending ? "Saving…" : submissionsFeedback.saved}
        onCheckedChange={(portalAllowSubmissions) => void patch(submissionsFeedback, { portalAllowSubmissions })}
      />

      <SwitchRow
        label="Allow public comments"
        description="Let visitors read and post threaded comments on public features."
        checked={project.portalAllowComments}
        disabled={!admin}
        busy={anyPending}
        status={commentsFeedback.pending ? "Saving…" : commentsFeedback.saved}
        onCheckedChange={(portalAllowComments) => void patch(commentsFeedback, { portalAllowComments })}
      />

      {toggleError && <StatusBanner className="text-xs">{toggleError}</StatusBanner>}
    </div>
  );
}
