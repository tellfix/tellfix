import { useState } from "react";
import { ExternalLink } from "lucide-react";
import type { Project } from "@tellfix/shared";

import { ApiError, api, isAuthRedirect } from "../lib/api";
import { savedFields, type ProjectChange } from "../lib/useProject";
import { CopyButton } from "./CopyButton";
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

function ToggleRow({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm text-emphasis">{label}</p>
        <p className="mt-0.5 text-xs text-muted">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 focus-ring disabled:opacity-50 ${
          checked ? "justify-end bg-brand" : "justify-start bg-interactive-hover"
        }`}
      >
        <span aria-hidden className={`block h-4 w-4 rounded-full ${checked ? "bg-background" : "bg-elevated"}`} />
      </button>
    </div>
  );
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
  const [error, setError] = useState<string | null>(null);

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

  async function patch(body: {
    portalEnabled?: boolean;
    portalSlug?: string | null;
    portalShowDeclined?: boolean;
    portalAllowSubmissions?: boolean;
    portalAllowComments?: boolean;
  }) {
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateProject(project.id, body);
      onChange(savedFields(updated, body));
      if (body.portalSlug !== undefined) {
        setSlug(updated.portalSlug ?? "");
      }
    } catch (err) {
      if (!isAuthRedirect(err)) setError(formatError(err));
    } finally {
      setSaving(false);
    }
  }

  function toggleEnabled(next: boolean) {
    if (!next) {
      void patch({ portalEnabled: false });
      return;
    }
    const candidate = normalizedDraft || project.portalSlug || "";
    if (!candidate) {
      setError("Choose a portal slug before enabling the public portal.");
      return;
    }
    if (!SLUG_PATTERN.test(candidate)) {
      setError(SLUG_RULE);
      return;
    }
    void patch({ portalEnabled: true, portalSlug: candidate });
  }

  function saveSlug(e: React.SubmitEvent) {
    e.preventDefault();
    if (!normalizedDraft) {
      if (project.portalEnabled) {
        setError("Disable the public portal before clearing its slug.");
        return;
      }
      void patch({ portalSlug: null });
      return;
    }
    if (!SLUG_PATTERN.test(normalizedDraft)) {
      setError(SLUG_RULE);
      return;
    }
    void patch({ portalSlug: normalizedDraft });
  }

  return (
    <div className="space-y-5 rounded-xl bg-elevated p-5">
      <ToggleRow
        label="Enable public voting portal"
        description="Publish a guest-accessible roadmap and upvote board for features you mark public."
        checked={project.portalEnabled}
        disabled={!admin || saving}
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
            disabled={!admin || saving}
            maxLength={SLUG_MAX}
            onChange={(e) => {
              setSlug(e.target.value.toLowerCase());
              setError(null);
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
              className="inline-flex items-center gap-1 text-xs text-emphasis underline underline-offset-4 focus-ring"
            >
              Open <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>
      )}

      <ToggleRow
        label="Show declined features on portal"
        description="Off by default so the public roadmap focuses on open and shipped work."
        checked={project.portalShowDeclined}
        disabled={!admin || saving}
        onChange={(portalShowDeclined) => void patch({ portalShowDeclined })}
      />

      <ToggleRow
        label="Allow guest idea submissions"
        description="Let visitors suggest new ideas on the public portal. Submissions stay in your private triage queue until an admin publishes them."
        checked={project.portalAllowSubmissions}
        disabled={!admin || saving}
        onChange={(portalAllowSubmissions) => void patch({ portalAllowSubmissions })}
      />

      <ToggleRow
        label="Allow public comments"
        description="Let visitors read and post threaded comments on public features."
        checked={project.portalAllowComments}
        disabled={!admin || saving}
        onChange={(portalAllowComments) => void patch({ portalAllowComments })}
      />

      {error && (
        <p role="alert" className="text-xs text-error">
          {error}
        </p>
      )}
    </div>
  );
}
