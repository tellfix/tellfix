import { AlertCircle, CheckCircle2, Radio, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { Project, ProjectInstallStatus } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { canAdmin } from "../lib/team";
import { timeAgo } from "../lib/utils";
import { Button } from "./ui/button";

const POLL_INTERVAL_MS = 5000;

interface VerifyInstallPanelProps {
  project: Project;
  onProjectChange?: (project: Project) => void;
  showSettingsLink?: boolean;
  /** Disable background polling in tests when desired; defaults to POLL_INTERVAL_MS. */
  pollIntervalMs?: number;
}

/** Live install verification panel backed by GET /api/projects/:id/install-status.
 *  Shows the latest widget access ping (origin + timestamp) or flags an
 *  "Origin not allowed" error with a one-click admin "Add origin" shortcut. */
export function VerifyInstallPanel({
  project,
  onProjectChange,
  showSettingsLink = false,
  pollIntervalMs = POLL_INTERVAL_MS,
}: VerifyInstallPanelProps) {
  const [status, setStatus] = useState<ProjectInstallStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [addingOrigin, setAddingOrigin] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const admin = canAdmin(project.team.role);

  const refresh = useCallback(
    async (manual = false) => {
      if (manual) setChecking(true);
      try {
        const next = await api.getInstallStatus(project.id);
        setStatus(next);
        setError(null);
      } catch (e) {
        if (!isAuthRedirect(e)) {
          setError((e as Error).message);
        }
      } finally {
        if (manual) setChecking(false);
      }
    },
    [project.id],
  );

  useEffect(() => {
    let active = true;
    void api
      .getInstallStatus(project.id)
      .then((next) => {
        if (!active) return;
        setStatus(next);
        setError(null);
      })
      .catch((e) => {
        if (!active || isAuthRedirect(e)) return;
        setError((e as Error).message);
      });

    if (pollIntervalMs <= 0) return () => { active = false; };
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void api
        .getInstallStatus(project.id)
        .then((next) => {
          if (!active) return;
          setStatus(next);
          setError(null);
        })
        .catch(() => {
          // Keep last known status during background poll blips.
        });
    }, pollIntervalMs);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [project.id, pollIntervalMs]);

  const lastSignal = status?.lastSignal ?? null;
  const blockedOrigin =
    lastSignal?.outcome === "origin_blocked" && lastSignal.origin ? lastSignal.origin : null;
  const alreadyAllowed =
    blockedOrigin !== null &&
    (project.allowedOrigins.length === 0 ||
      project.allowedOrigins.some((o) => o.toLowerCase() === blockedOrigin.toLowerCase()));

  async function handleAddOrigin() {
    if (!blockedOrigin || addingOrigin) return;
    setAddingOrigin(true);
    setError(null);
    try {
      const nextOrigins = [...project.allowedOrigins, blockedOrigin];
      const updated = await api.updateProject(project.id, { allowedOrigins: nextOrigins });
      onProjectChange?.(updated);
      await refresh(false);
    } catch (e) {
      if (!isAuthRedirect(e)) {
        setError((e as Error).message);
      }
    } finally {
      setAddingOrigin(false);
    }
  }

  return (
    <section aria-label="Verify install" className="rounded-xl bg-elevated p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-bold text-emphasis">Verify install</h2>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => void refresh(true)}
          disabled={checking}
        >
          <RefreshCw aria-hidden className="h-3.5 w-3.5" />
          {checking ? "Checking..." : "Check again"}
        </Button>
      </div>

      <div className="mt-3 space-y-2.5 text-sm">
        {error && (
          <p role="alert" className="flex items-center gap-2 text-error">
            <AlertCircle aria-hidden className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </p>
        )}

        {!error && !lastSignal && (
          <div className="flex items-start gap-2 text-muted">
            <Radio aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-default" />
            <p>
              Waiting for the widget to load. Open your app in a browser tab (including localhost or staging) and
              Tellfix will confirm the connection automatically.
            </p>
          </div>
        )}

        {!error && lastSignal?.outcome === "ok" && (
          <div className="flex items-center gap-2 text-default">
            <CheckCircle2 aria-hidden className="h-4 w-4 shrink-0 text-emphasis" />
            <span>
              {lastSignal.origin
                ? `Verified on ${lastSignal.origin} - ${timeAgo(lastSignal.seenAt)}`
                : `Verified - ${timeAgo(lastSignal.seenAt)}`}
            </span>
          </div>
        )}

        {!error && lastSignal?.outcome === "origin_blocked" && alreadyAllowed && blockedOrigin && (
          <div className="flex items-center gap-2 text-default">
            <CheckCircle2 aria-hidden className="h-4 w-4 shrink-0 text-emphasis" />
            <span>Added {blockedOrigin}. Reload your app to confirm the connection.</span>
          </div>
        )}

        {!error && lastSignal?.outcome === "origin_blocked" && !alreadyAllowed && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div role="alert" className="flex items-center gap-2 text-error">
              <AlertCircle aria-hidden className="h-4 w-4 shrink-0" />
              <span>
                {blockedOrigin
                  ? `Origin not allowed: ${blockedOrigin} - ${timeAgo(lastSignal.seenAt)}`
                  : `Origin not allowed - ${timeAgo(lastSignal.seenAt)}`}
              </span>
            </div>
            {admin && blockedOrigin && (
              <Button
                type="button"
                size="sm"
                onClick={() => void handleAddOrigin()}
                disabled={addingOrigin}
              >
                {addingOrigin ? "Adding..." : "Add origin"}
              </Button>
            )}
          </div>
        )}

        {showSettingsLink && (
          <div className="pt-1">
            <Link
              to={`/projects/${project.id}/settings`}
              className="text-xs font-bold text-emphasis underline underline-offset-4"
            >
              Manage allowed domains in Settings
            </Link>
          </div>
        )}
      </div>
    </section>
  );
}
