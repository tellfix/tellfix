import { AlertCircle, CheckCircle2, Radio, RefreshCw, Send } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import type { Issue, Project, ProjectInstallStatus } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { canAdmin } from "../lib/team";
import { timeAgo } from "../lib/utils";
import { Button } from "./ui/button";

const POLL_INTERVAL_MS = 5000;

interface VerifyInstallPanelProps {
  project: Project;
  onProjectChange?: (project: Project) => void;
  onTestReportCreated?: (issue: Issue) => void;
  showSettingsLink?: boolean;
  /** How often to ask again while the tab is visible; 0 asks once. */
  pollIntervalMs?: number;
}

/** Whether `origin` is already on the list, so adding it would change nothing. */
function listed(origins: readonly string[], origin: string): boolean {
  return origins.some((o) => o.toLowerCase() === origin.toLowerCase());
}

/** Actionable remediation guidance when sending a test report fails. */
function testReportRemediation(message: string, projectKey: string): string {
  if (/origin|403|not allowed/i.test(message)) {
    return "Add this site's origin under Settings > General > Domains, then try again.";
  }
  if (/project key|unknown project|401/i.test(message)) {
    return `Verify that your snippet uses project key ${projectKey} from Settings > General.`;
  }
  return `Check your project key (${projectKey}) and allowed domains in Settings, then try again.`;
}

/** Live install verification panel backed by GET /api/projects/:id/install-status.
 *  Shows the latest widget access ping that got in (origin and time), a ping
 *  turned away by allowed domains with an "Add origin" shortcut for admins,
 *  and a "Send test report" action to confirm report ingestion end to end. */
export function VerifyInstallPanel({
  project,
  onProjectChange,
  onTestReportCreated,
  showSettingsLink = false,
  pollIntervalMs = POLL_INTERVAL_MS,
}: VerifyInstallPanelProps) {
  const [status, setStatus] = useState<ProjectInstallStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [addingOrigin, setAddingOrigin] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [testReport, setTestReport] = useState<Issue | null>(null);
  const [testError, setTestError] = useState<{ message: string; remediation: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  async function handleSendTestReport() {
    if (sendingTest) return;
    setSendingTest(true);
    setTestError(null);
    try {
      const created = await api.createSampleReport(project.id);
      setTestReport(created);
      onTestReportCreated?.(created);
    } catch (e) {
      if (!isAuthRedirect(e)) {
        const message = (e as Error).message || "Could not send test report.";
        setTestError({ message, remediation: testReportRemediation(message, project.key) });
      }
    } finally {
      setSendingTest(false);
    }
  }

  const lastOk = status?.lastOk ?? null;
  const lastBlocked = status?.lastBlocked ?? null;
  // A ping turned away matters only while it is the latest word: once a page
  // on an allowed domain has loaded since, the install works.
  const blocked = lastBlocked && (!lastOk || lastBlocked.seenAt > lastOk.seenAt) ? lastBlocked : null;
  const blockedOrigin = blocked?.origin ?? null;
  const nowAllowed =
    blockedOrigin !== null && (project.allowedOrigins.length === 0 || listed(project.allowedOrigins, blockedOrigin));

  async function handleAddOrigin() {
    if (!blockedOrigin || addingOrigin) return;
    // Anyone with the project key can send any Origin from a script, so the
    // address shown is a claim, not proof: the admin says it is theirs.
    if (!window.confirm(`Let ${blockedOrigin} send reports to ${project.name}? Only add a site you run.`)) return;
    setAddingOrigin(true);
    setError(null);
    try {
      const updated = await api.updateProject(project.id, {
        allowedOrigins: [...project.allowedOrigins, blockedOrigin],
      });
      onProjectChange?.(updated);
      await load(false);
    } catch (e) {
      if (!isAuthRedirect(e)) setError((e as Error).message);
    } finally {
      setAddingOrigin(false);
    }
  }

  return (
    <section aria-label="Verify install" className="rounded-xl bg-elevated p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-emphasis">Verify install</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void handleSendTestReport()}
            disabled={sendingTest}
          >
            <Send aria-hidden className="h-3.5 w-3.5" />
            {sendingTest ? "Sending test report..." : "Send test report"}
          </Button>
          <Button type="button" variant="secondary" size="sm" onClick={() => void checkAgain()} disabled={checking}>
            <RefreshCw aria-hidden className="h-3.5 w-3.5" />
            {checking ? "Checking..." : "Check again"}
          </Button>
        </div>
      </div>

      <div className="mt-3 space-y-2.5 text-sm">
        {error && (
          <p role="alert" className="flex items-center gap-2 text-error">
            <AlertCircle aria-hidden className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </p>
        )}

        {!error && status && !lastOk && !blocked && (
          <div className="flex items-start gap-2 text-muted">
            <Radio aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-default" />
            <p>
              Waiting for the widget to load. Open your app in a browser tab (including localhost or staging) and
              Tellfix will confirm the connection automatically.
            </p>
          </div>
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
          <div className="flex items-center gap-2 text-default">
            <CheckCircle2 aria-hidden className="h-4 w-4 shrink-0 text-emphasis" />
            <span>Added {blockedOrigin}. Reload your app to confirm the connection.</span>
          </div>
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
              <Button type="button" size="sm" onClick={() => void handleAddOrigin()} disabled={addingOrigin}>
                {addingOrigin ? "Adding..." : "Add origin"}
              </Button>
            )}
          </div>
        )}

        {testReport && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-default">
            <span className="flex items-center gap-1.5">
              <CheckCircle2 aria-hidden className="h-3.5 w-3.5 shrink-0 text-emphasis" />
              <span>Sample test report created.</span>
            </span>
            <Link
              to={`/projects/${project.id}/issues/${testReport.id}`}
              className="font-bold text-emphasis underline underline-offset-4"
            >
              View or delete report
            </Link>
          </div>
        )}

        {testError && (
          <div role="alert" className="space-y-1 text-xs text-error">
            <p className="flex items-center gap-1.5 font-bold">
              <AlertCircle aria-hidden className="h-3.5 w-3.5 shrink-0" />
              <span>{testError.message}</span>
            </p>
            <p className="text-muted">{testError.remediation}</p>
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
    </section>
  );
}
