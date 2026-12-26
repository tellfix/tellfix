import { AlertCircle, CheckCircle2, Radio, RefreshCw, Send, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import type { Issue, Project, ProjectInstallStatus } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { canAdmin } from "../lib/team";
import { timeAgo } from "../lib/utils";
import type { ProjectChange } from "../lib/useProject";
import { useConfirm } from "./confirm-context";
import { Button } from "./ui/button";
import { useLiveAnnouncer } from "./ui/live-announcer-context";
import { Loading } from "./ui/loading";
import { StatusBanner } from "./ui/status-banner";

const POLL_INTERVAL_MS = 5000;

interface VerifyInstallPanelProps {
  project: Project;
  onProjectChange?: (changed: ProjectChange) => void;
  showSampleAction?: boolean;
  showSettingsLink?: boolean;
  /** How often to ask again while the tab is visible; 0 asks once. */
  pollIntervalMs?: number;
}

/** Whether `origin` is already on the list, so adding it would change nothing. */
function listed(origins: readonly string[], origin: string): boolean {
  return origins.some((o) => o.toLowerCase() === origin.toLowerCase());
}

/** Only a widget ping verifies installation. Reset all pending results when
 *  navigating between projects, even if a request completes after the switch. */
export function VerifyInstallPanel(props: VerifyInstallPanelProps) {
  return <ProjectInstallPanel key={props.project.id} {...props} />;
}

function ProjectInstallPanel({
  project,
  onProjectChange,
  showSampleAction = true,
  showSettingsLink = false,
  pollIntervalMs = POLL_INTERVAL_MS,
}: VerifyInstallPanelProps) {
  const confirm = useConfirm();
  const [status, setStatus] = useState<ProjectInstallStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [creatingSample, setCreatingSample] = useState(false);
  const [sampleReport, setSampleReport] = useState<Issue | null>(null);
  const [sampleError, setSampleError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { announce } = useLiveAnnouncer();
  const waitedRef = useRef(false);

  const admin = canAdmin(project.team.role);

  /** Asks for the status. A failed background poll keeps what was shown. */
  const load = useCallback(
    (quiet: boolean, active: () => boolean = () => true) =>
      api.getInstallStatus(project.id).then(
        (next) => {
          if (!active()) return;
          setStatus(next);
          setError(null);
        },
        (e: unknown) => {
          if (!active() || quiet || isAuthRedirect(e)) return;
          setError((e as Error).message);
        },
      ),
    [project.id],
  );

  useEffect(() => {
    let active = true;
    const isActive = () => active;
    void load(false, isActive);
    const timer =
      pollIntervalMs > 0
        ? window.setInterval(() => {
            if (!document.hidden) void load(true, isActive);
          }, pollIntervalMs)
        : undefined;
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [load, pollIntervalMs]);

  async function checkAgain() {
    setChecking(true);
    await load(false);
    setChecking(false);
  }

  async function handleCreateSample() {
    if (creatingSample) return;
    setCreatingSample(true);
    setSampleReport(null);
    setSampleError(null);
    try {
      setSampleReport(await api.createSampleReport(project.id));
    } catch (e) {
      if (!isAuthRedirect(e)) {
        setSampleError((e as Error).message || "Could not create the sample report.");
      }
    } finally {
      setCreatingSample(false);
    }
  }

  const initialLoading = status === null && error === null;
  const busy = initialLoading || checking;
  const lastOk = status?.lastOk ?? null;
  const lastBlocked = status?.lastBlocked ?? null;
  // A ping turned away matters only while it is the latest word: once a page
  // on an allowed domain has loaded since, the install works.
  const blocked = lastBlocked && (!lastOk || lastBlocked.seenAt > lastOk.seenAt) ? lastBlocked : null;
  const blockedOrigin = blocked?.origin ?? null;
  const nowAllowed =
    blockedOrigin !== null && (project.allowedOrigins.length === 0 || listed(project.allowedOrigins, blockedOrigin));
  const waiting = status !== null && !lastOk;
  const verified = lastOk !== null;
  const verifiedOrigin = lastOk?.origin ?? null;

  // Said once, when the wait ends: not on a page opened after the install
  // worked, nor again when a second site of the project loads the widget.
  useEffect(() => {
    if (waiting) waitedRef.current = true;
    if (!verified || !waitedRef.current) return;
    waitedRef.current = false;
    announce(verifiedOrigin ? `Verified on ${verifiedOrigin}.` : "Install verified.", "polite");
  }, [waiting, verified, verifiedOrigin, announce]);

  function handleAddOrigin() {
    if (!blockedOrigin) return;
    // Anyone with the project key can send any Origin from a script, so the
    // address shown is a claim, not proof: the admin says it is theirs.
    void confirm({
      title: `Allow ${blockedOrigin}?`,
      description: `Let ${blockedOrigin} send reports to ${project.name}. Only add a site you run.`,
      confirmLabel: "Add origin",
      busyLabel: "Adding…",
      tone: "neutral",
      icon: <ShieldCheck className="size-4" />,
      onConfirm: async () => {
        setError(null);
        const updated = await api.updateProject(project.id, {
          allowedOrigins: [...project.allowedOrigins, blockedOrigin],
        });
        onProjectChange?.({ id: project.id, allowedOrigins: updated.allowedOrigins });
        await load(false);
      },
    });
  }

  return (
    <section aria-label="Verify install" className="rounded-xl bg-elevated p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-emphasis">Verify install</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={() => void checkAgain()} disabled={busy}>
            <RefreshCw aria-hidden className="h-3.5 w-3.5" />
            {busy ? "Checking..." : "Check again"}
          </Button>
        </div>
      </div>

      <div className="mt-3 min-h-6 space-y-2.5 text-sm">
        {initialLoading && <Loading label="Checking install status..." className="block" />}

        {error && (
          <p role="alert" className="flex items-center gap-2 text-error">
            <AlertCircle aria-hidden className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </p>
        )}

        {!error && status && !lastOk && !blocked && (
          <StatusBanner variant="status" as="div" className="flex items-start gap-2 text-muted">
            <Radio aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-default" />
            <p>
              Waiting for the widget to load. Open your app in a browser tab (including localhost or staging) and
              Tellfix will confirm the connection automatically.
            </p>
          </StatusBanner>
        )}

        {!error && lastOk && (
          <div className="flex items-center gap-2 text-default">
            <CheckCircle2 aria-hidden className="h-4 w-4 shrink-0 text-emphasis" />
            <span>
              {lastOk.origin
                ? `Verified on ${lastOk.origin} - ${timeAgo(lastOk.seenAt)}`
                : `Verified - ${timeAgo(lastOk.seenAt)}`}
            </span>
          </div>
        )}

        {!error && blocked && nowAllowed && blockedOrigin && (
          <StatusBanner variant="status" as="div" className="flex items-center gap-2">
            <CheckCircle2 aria-hidden className="h-4 w-4 shrink-0 text-emphasis" />
            <span>Added {blockedOrigin}. Reload your app to confirm the connection.</span>
          </StatusBanner>
        )}

        {!error && blocked && !nowAllowed && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div role="alert" className="flex items-center gap-2 text-error">
              <AlertCircle aria-hidden className="h-4 w-4 shrink-0" />
              <span>
                {blockedOrigin
                  ? `Origin not allowed: ${blockedOrigin} - ${timeAgo(blocked.seenAt)}`
                  : `Origin not allowed - ${timeAgo(blocked.seenAt)}`}
              </span>
            </div>
            {admin && blockedOrigin && (
              <Button type="button" size="sm" onClick={handleAddOrigin}>
                Add origin
              </Button>
            )}
          </div>
        )}

        {showSettingsLink && (
          <div className="pt-1">
            <Link
              to={`/projects/${project.id}/settings?tab=general`}
              className="text-xs font-bold text-emphasis underline underline-offset-4"
            >
              Manage allowed domains in Settings
            </Link>
          </div>
        )}
      </div>
      {showSampleAction && (
        <div className="mt-5 space-y-2">
          <p className="text-xs text-muted">
            Preview a report in your inbox. This skips the widget and integrations, so it won’t verify your install.
          </p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void handleCreateSample()}
            disabled={creatingSample}
          >
            <Send aria-hidden className="h-3.5 w-3.5" />
            {creatingSample ? "Creating sample report..." : "Create sample report"}
          </Button>
          {sampleReport && (
            <StatusBanner
              variant="status"
              as="div"
              className="flex flex-wrap items-center justify-between gap-2 text-xs"
            >
              <span className="flex items-center gap-1.5">
                <CheckCircle2 aria-hidden className="h-3.5 w-3.5 shrink-0 text-emphasis" />
                <span>Sample report created.</span>
              </span>
              <Link
                to={`/projects/${project.id}/issues/${sampleReport.id}`}
                className="font-bold text-emphasis underline underline-offset-4"
              >
                View sample report
              </Link>
            </StatusBanner>
          )}

          {sampleError && (
            <p role="alert" className="text-xs text-error">
              {sampleError}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
