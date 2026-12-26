import { useEffect, useState } from "react";
import { Link, Outlet, useLocation, useParams } from "react-router";
import { BarChart3, LayoutGrid, LifeBuoy, Lightbulb, Settings, Users } from "lucide-react";
import type { BillingState, Project, Team } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { cachedProjects, loadProjects, setCachedProjects } from "../lib/boot-cache";
import { useModules } from "../lib/modules";
import { type PageKey, preloadPage, scheduleIdlePreload } from "../lib/route-preload";
import { SUPPORT_URL } from "../lib/support";
import { ALL_PROJECTS, LAST_PROJECT_KEY, type ProjectOutletContext } from "../lib/useProject";
import { cn } from "../lib/utils";
import { ProjectSwitcher } from "./ProjectSwitcher";
import { SkipLink } from "./SkipLink";
import { LoadError } from "./ui/load-error";
import { Loading } from "./ui/loading";
import { TrialCard } from "./TrialCard";
import { UserMenu } from "./UserMenu";
import { Wordmark } from "./Wordmark";

function NavItem({
  to,
  active,
  icon,
  label,
  count,
  preload,
}: {
  to: string;
  active: boolean;
  icon: React.ReactNode;
  label: string;
  count?: number;
  preload?: PageKey;
}) {
  const onIntent = preload ? () => void preloadPage(preload) : undefined;
  return (
    <Link
      to={to}
      aria-current={active ? "page" : undefined}
      onPointerEnter={onIntent}
      onFocus={onIntent}
      className={cn(
        "flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm [&_svg]:size-4 [&_svg]:shrink-0",
        active ? "bg-interactive-hover text-emphasis" : "text-muted hover:text-emphasis",
      )}
    >
      {icon}
      <span className="flex-1">{label}</span>
      {count !== undefined && <span className="text-xs text-muted">{count}</span>}
    </Link>
  );
}

function MobileTab({ to, active, label, preload }: { to: string; active: boolean; label: string; preload?: PageKey }) {
  const onIntent = preload ? () => void preloadPage(preload) : undefined;
  return (
    <Link
      to={to}
      aria-current={active ? "page" : undefined}
      onPointerEnter={onIntent}
      onFocus={onIntent}
      className={cn(
        // inset focus ring: the scrolling tab row would clip one drawn outside
        "shrink-0 rounded-md px-3 py-1.5 text-sm focus-visible:outline-offset-[-2px]",
        active ? "bg-interactive-hover text-emphasis" : "text-muted hover:text-emphasis",
      )}
    >
      {label}
    </Link>
  );
}

/** Sidebar shell for everything inside one project. Fetches the project list
 *  once and hands the current project to child routes via outlet context. */
export function ProjectLayout() {
  const { projectId } = useParams<{ projectId: string }>();
  const location = useLocation();
  const [projects, setProjects] = useState<Project[] | null>(() => cachedProjects());
  const [teams, setTeams] = useState<Team[]>([]);
  const [billing, setBilling] = useState<BillingState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { has } = useModules();
  const billingOn = has("billing");
  const teamsOn = has("teams");
  const featuresOn = has("features");

  useEffect(() => {
    const coreRoutes: PageKey[] = featuresOn ? ["Reports", "Report", "Features", "Feature"] : ["Reports", "Report"];
    return scheduleIdlePreload(coreRoutes);
  }, [featuresOn]);

  useEffect(() => {
    let cancelled = false;
    // Joins the loader's prefetch, or reuses a list that already landed, so
    // this costs no second request. Not skipped when the first render found
    // nothing cached: the prefetch can land between that render and this
    // effect, and skipping then would leave the spinner up for good.
    loadProjects()
      .then((next) => {
        if (!cancelled) setProjects(next);
      })
      .catch((e: Error) => {
        // A 401/402 is already navigating away; rendering it just flashes a
        // red banner over a page that is about to be replaced.
        if (!cancelled && !isAuthRedirect(e)) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const retry = () => {
    setError(null);
    setAttempt((n) => n + 1);
  };

  useEffect(() => {
    if (!teamsOn) return;
    let cancelled = false;
    api
      .listTeams()
      .then((nextTeams) => {
        if (!cancelled) setTeams(nextTeams);
      })
      .catch(() => {
        // Non-fatal: the switcher still renders teams derived from projects.
      });
    return () => {
      cancelled = true;
    };
  }, [teamsOn, attempt]);

  useEffect(() => {
    if (!billingOn) return;
    let cancelled = false;
    api
      .getBillingState()
      .then((state) => {
        if (!cancelled) setBilling(state);
      })
      .catch(() => {
        // Non-fatal: the sidebar still renders without the trial strip.
      });
    return () => {
      cancelled = true;
    };
  }, [billingOn]);

  // `/` forwards here next session
  useEffect(() => {
    if (projectId) localStorage.setItem(LAST_PROJECT_KEY, projectId);
  }, [projectId]);

  if (error) {
    return (
      <main id="main-content" tabIndex={-1} className="focus-ring-none">
        <LoadError variant="page" message={error} onRetry={retry} backLink={{ to: "/", label: "Back to projects" }} />
      </main>
    );
  }
  if (!projects) {
    return (
      <main id="main-content" tabIndex={-1} className="grid min-h-dvh place-items-center bg-background focus-ring-none">
        <Loading />
      </main>
    );
  }

  const isAll = projectId === ALL_PROJECTS;
  const project = isAll ? null : projects.find((p) => p.id === projectId);
  if (!isAll && !project) {
    return (
      <main
        id="main-content"
        tabIndex={-1}
        className="grid min-h-dvh place-items-center bg-background px-6 focus-ring-none"
      >
        <div className="text-center">
          <p className="text-sm text-default">This project doesn't exist, or isn't in a team you belong to.</p>
          <Link to="/" className="mt-2 inline-block text-sm text-emphasis underline underline-offset-4">
            Go to your projects
          </Link>
        </div>
      </main>
    );
  }

  const syncProjects = (updater: (prev: Project[] | null) => Project[] | null) =>
    setProjects((prev) => {
      const next = updater(prev);
      if (next) setCachedProjects(next);
      return next;
    });

  const onCreated = (next: Project) => syncProjects((prev) => (prev ? [next, ...prev] : [next]));

  const base = `/projects/${project?.id ?? ALL_PROJECTS}`;
  const isSettings = location.pathname.endsWith("/settings");
  const isTeam = location.pathname.endsWith("/team");
  const isAnalytics = location.pathname.endsWith("/analytics");
  const isFeatures = location.pathname.startsWith(`${base}/features`);
  const isReports = !isSettings && !isTeam && !isFeatures && !isAnalytics;
  // Feature requests count under Features, not Reports, when there is one.
  const bugCount = (p: Project) => (p.issueCount ?? 0) - (has("features") ? (p.featureRequestCount ?? 0) : 0);
  const reportCount = project ? bugCount(project) : projects.reduce((n, p) => n + bugCount(p), 0);
  const context: ProjectOutletContext = {
    project: project ?? null,
    projects,
    teams,
    addProject: onCreated,
    setProject: (next) => syncProjects((prev) => prev?.map((p) => (p.id === next.id ? { ...p, ...next } : p)) ?? prev),
    removeProject: (id) => syncProjects((prev) => prev?.filter((p) => p.id !== id) ?? prev),
    setTeamName: (teamId, name) => {
      syncProjects(
        (prev) => prev?.map((p) => (p.team.id === teamId ? { ...p, team: { ...p.team, name } } : p)) ?? prev,
      );
      setTeams((prev) => prev.map((t) => (t.id === teamId ? { ...t, name } : t)));
    },
  };

  return (
    <div className="min-h-dvh bg-background lg:flex lg:h-dvh lg:overflow-hidden">
      <SkipLink />
      <aside className="hidden lg:flex lg:w-60 lg:shrink-0 lg:flex-col">
        <div className="px-4 pb-4 pt-5">
          <Wordmark />
        </div>
        <div className="px-3">
          <ProjectSwitcher current={project ?? null} projects={projects} teams={teams} onCreated={onCreated} />
        </div>
        <nav aria-label="Project navigation" className="mt-4 flex flex-col gap-0.5 px-3">
          <NavItem
            to={base}
            active={isReports}
            icon={<LayoutGrid />}
            label="Reports"
            count={reportCount}
            preload="Reports"
          />
          {project && (
            <NavItem
              to={`${base}/analytics`}
              active={isAnalytics}
              icon={<BarChart3 />}
              label="Analytics"
              preload="Analytics"
            />
          )}
          {project && has("features") && (
            <NavItem
              to={`${base}/features`}
              active={isFeatures}
              icon={<Lightbulb />}
              label="Features"
              count={project.featureRequestCount}
              preload="Features"
            />
          )}
          {project && (
            <NavItem
              to={`${base}/settings`}
              active={isSettings}
              icon={<Settings />}
              label="Settings"
              preload="Settings"
            />
          )}
          {project && has("teams") && (
            <NavItem to={`${base}/team`} active={isTeam} icon={<Users />} label="Team" preload="Team" />
          )}
          {SUPPORT_URL && (
            <a
              href={SUPPORT_URL}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm text-muted hover:text-emphasis [&_svg]:size-4 [&_svg]:shrink-0"
            >
              <LifeBuoy />
              <span className="flex-1">Help &amp; support</span>
            </a>
          )}
        </nav>
        <div className="mt-auto flex flex-col gap-2 p-2">
          {billing && !billing.exempt && !billing.subscription?.hasAccess && billing.trial?.status === "active" && (
            <TrialCard trial={billing.trial} />
          )}
          <UserMenu />
        </div>
      </aside>

      <div className="flex min-h-dvh min-w-0 flex-1 flex-col lg:min-h-0">
        <header className="sticky top-0 z-10 bg-background lg:hidden">
          <div className="flex items-center gap-2 px-4 py-2.5">
            {/* the switcher keeps room to read the project; the tabs scroll */}
            <div className="min-w-32 flex-1">
              <ProjectSwitcher current={project ?? null} projects={projects} teams={teams} onCreated={onCreated} />
            </div>
            <nav
              aria-label="Mobile project navigation"
              className="flex min-w-0 gap-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none]"
            >
              <MobileTab to={base} active={isReports} label="Reports" preload="Reports" />
              {project && (
                <MobileTab to={`${base}/analytics`} active={isAnalytics} label="Analytics" preload="Analytics" />
              )}
              {project && has("features") && (
                <MobileTab to={`${base}/features`} active={isFeatures} label="Features" preload="Features" />
              )}
              {project && <MobileTab to={`${base}/settings`} active={isSettings} label="Settings" preload="Settings" />}
              {project && has("teams") && <MobileTab to={`${base}/team`} active={isTeam} label="Team" preload="Team" />}
              {has("billing") && (
                <MobileTab to="/billing" active={location.pathname === "/billing"} label="Billing" preload="Billing" />
              )}
              {SUPPORT_URL && (
                <a
                  href={SUPPORT_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="shrink-0 rounded-md px-3 py-1.5 text-sm text-muted hover:text-emphasis focus-visible:outline-offset-[-2px]"
                >
                  Support
                </a>
              )}
            </nav>
            <UserMenu compact />
          </div>
        </header>
        <main id="main-content" tabIndex={-1} className="flex min-h-0 flex-1 flex-col focus-ring-none">
          <Outlet context={context} />
        </main>
      </div>
    </div>
  );
}
