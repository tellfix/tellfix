import { useState } from "react";
import { ExternalLink } from "lucide-react";
import type { Project } from "@tellfix/shared";

import { ApiError, api, isAuthRedirect } from "../lib/api";
import { savedFields, type ProjectChange } from "../lib/useProject";
import { CopyButton } from "./CopyButton";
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
  const [saving, setSaving] = useState(false);
  const [slugError, setSlugError] = useState<string | null>(null);
  const [toggleError, setToggleError] = useState<string | null>(null);

  const normalizedDraft = slug.trim().toLowerCase();
  const slugDirty = normalizedDraft !== (project.portalSlug ?? "");
  const activeUrl = project.portalEnabled && project.portalSlug ? portalUrlFor(project.portalSlug) : null;

  function formatError(err: unknown): string {
    if (err instanceof ApiError) {
      if (err.body.code === "portal_slug_taken") return "That portal slug is already in use by another project.";
      if (err.body.code === "portal_slug_required") return "Choose a portal slug before enabling the public portal.";
    }
    return (err as Error).message;
  }

  function isSlugApiError(err: unknown): boolean {
    return (
      err instanceof ApiError && (err.body.code === "portal_slug_taken" || err.body.code === "portal_slug_required")
    );
  }

  async function patch(
    body: {
      portalEnabled?: boolean;
      portalSlug?: string | null;
      portalShowDeclined?: boolean;
      portalAllowSubmissions?: boolean;
      portalAllowComments?: boolean;
    },
    source: "slug" | "toggle",
  ) {
    setSaving(true);
    setSlugError(null);
    setToggleError(null);
    try {
      const updated = await api.updateProject(project.id, body);
      onChange(savedFields(updated, body));
      if (body.portalSlug !== undefined) {
        setSlug(updated.portalSlug ?? "");
      }
    } catch (err) {
      if (!isAuthRedirect(err)) {
        const message = formatError(err);
        if (source === "slug" || isSlugApiError(err)) setSlugError(message);
        else setToggleError(message);
      }
    } finally {
      setSaving(false);
    }
  }

  function toggleEnabled(next: boolean) {
    if (!next) {
      void patch({ portalEnabled: false }, "toggle");
      return;
    }
    const candidate = normalizedDraft || project.portalSlug || "";
    if (!candidate) {
      setToggleError(null);
      setSlugError("Choose a portal slug before enabling the public portal.");
      return;
    }
    if (!SLUG_PATTERN.test(candidate)) {
      setToggleError(null);
      setSlugError(SLUG_RULE);
      return;
    }
    void patch({ portalEnabled: true, portalSlug: candidate }, "toggle");
  }

  function saveSlug(e: React.SubmitEvent) {
    e.preventDefault();
    if (!normalizedDraft) {
      if (project.portalEnabled) {
        setToggleError(null);
        setSlugError("Disable the public portal before clearing its slug.");
        return;
      }
      void patch({ portalSlug: null }, "slug");
      return;
    }
    if (!SLUG_PATTERN.test(normalizedDraft)) {
      setToggleError(null);
      setSlugError(SLUG_RULE);
      return;
    }
    void patch({ portalSlug: normalizedDraft }, "slug");
  }

  return (
    <div className="space-y-5 rounded-xl bg-elevated p-5">
      <SwitchRow
        label="Enable public voting portal"
        description="Publish a guest-accessible roadmap and upvote board for features you mark public."
        checked={project.portalEnabled}
        disabled={!admin}
        busy={saving}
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
                disabled={!admin || saving}
                maxLength={SLUG_MAX}
                onChange={(e) => {
                  setSlug(e.target.value.toLowerCase());
                  setSlugError(null);
                }}
                placeholder="acme-app"
                className="flex-1"
              />
              {admin && (
                <Button type="submit" variant="outline" size="sm" disabled={saving || !slugDirty}>
                  Save slug
                </Button>
              )}
            </div>
          )}
        </FormField>
      </form>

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

      <SwitchRow
        label="Show declined features on portal"
        description="Off by default so the public roadmap focuses on open and shipped work."
        checked={project.portalShowDeclined}
        disabled={!admin}
        busy={saving}
        onCheckedChange={(portalShowDeclined) => void patch({ portalShowDeclined }, "toggle")}
      />

      <SwitchRow
        label="Allow guest idea submissions"
        description="Let visitors suggest new ideas on the public portal. Submissions stay in your private triage queue until an admin publishes them."
        checked={project.portalAllowSubmissions}
        disabled={!admin}
        busy={saving}
        onCheckedChange={(portalAllowSubmissions) => void patch({ portalAllowSubmissions }, "toggle")}
      />

      <SwitchRow
        label="Allow public comments"
        description="Let visitors read and post threaded comments on public features."
        checked={project.portalAllowComments}
        disabled={!admin}
        busy={saving}
        onCheckedChange={(portalAllowComments) => void patch({ portalAllowComments }, "toggle")}
      />

      {toggleError && <StatusBanner className="text-xs">{toggleError}</StatusBanner>}
    </div>
  );
}
