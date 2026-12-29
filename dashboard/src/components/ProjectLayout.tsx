import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, Outlet, useLocation, useNavigate, useParams } from "react-router";
import {
  BarChart3,
  Bookmark,
  ChevronDown,
  ChevronRight,
  LayoutGrid,
  LifeBuoy,
  Lightbulb,
  Plus,
  Settings,
  User,
  Users,
  Zap,
} from "lucide-react";
import type { BillingState, Project, SavedView, Team } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { cachedProjects, loadProjects, setCachedProjects } from "../lib/boot-cache";
import { useModules } from "../lib/modules";
import { savedViewFiltersToSearchParams } from "../lib/reports-params";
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
      {count !== undefined && <span className="text-xs tabular-nums text-muted">{count}</span>}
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

function SavedViewIcon({ view }: { view: SavedView }) {
  if (view.filters.filter === "crash") return <Zap className="size-3.5 shrink-0" aria-hidden />;
  if (view.visibility === "team") return <Users className="size-3.5 shrink-0" aria-hidden />;
  if (view.visibility === "personal") return <User className="size-3.5 shrink-0" aria-hidden />;
  return <Bookmark className="size-3.5 shrink-0" aria-hidden />;
}

/** Sidebar shell for everything inside one project. Fetches the project list
 *  once and hands the current project to child routes via outlet context. */
export function ProjectLayout() {
  const { projectId } = useParams<{ projectId: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const [projects, setProjects] = useState<Project[] | null>(() => cachedProjects());
  const [teams, setTeams] = useState<Team[]>([]);
  const [billing, setBilling] = useState<BillingState | null>(null);
  const [viewsState, setViewsState] = useState<{ scope: string; items: SavedView[] } | null>(null);
  const [viewsOpen, setViewsOpen] = useState(true);
  const [saveViewScope, setSaveViewScope] = useState<string | null>(null);
  const clearSaveViewRequest = useCallback(() => setSaveViewScope(null), []);
  const [lastReportsSearch, setLastReportsSearch] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { has } = useModules();
  const billingOn = has("billing");
  const teamsOn = has("teams");
  const featuresOn = has("features");
  const collaborationOn = has("collaboration");
  const scope = projectId ?? ALL_PROJECTS;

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

  useEffect(() => {
    if (!collaborationOn || !projectId) return;
    let cancelled = false;
    api
      .listSavedViews(projectId)
      .then((items) => {
        if (!cancelled) setViewsState({ scope: projectId, items });
      })
      .catch(() => {
        // Non-fatal: the sidebar still renders without saved views.
      });
    return () => {
      cancelled = true;
    };
  }, [collaborationOn, projectId, attempt]);

  const savedViews = useMemo(() => (viewsState?.scope === scope ? viewsState.items : []), [viewsState, scope]);
  const pinnedViews = useMemo(() => savedViews.filter((v) => v.pinned), [savedViews]);

  const sortViews = useCallback(
    (items: SavedView[]) =>
      [...items].sort(
        (a, b) =>
          Number(b.pinned) - Number(a.pinned) ||
          a.name.localeCompare(b.name) ||
          a.createdAt.localeCompare(b.createdAt) ||
          a.id.localeCompare(b.id),
      ),
    [],
  );

  const addSavedView = useCallback(
    (next: SavedView) => {
      setViewsState((prev) => {
        const list = prev?.scope === scope ? prev.items.filter((v) => v.id !== next.id) : [];
        return { scope, items: sortViews([...list, next]) };
      });
    },
    [scope, sortViews],
  );

  const updateSavedView = useCallback(
    (next: SavedView) => {
      setViewsState((prev) => {
        const list = prev?.scope === scope ? prev.items : [];
        const exists = list.some((v) => v.id === next.id);
        return {
          scope,
          items: sortViews(exists ? list.map((v) => (v.id === next.id ? next : v)) : [...list, next]),
        };
      });
    },
    [scope, sortViews],
  );

  const removeSavedView = useCallback(
    (id: string) => {
      setViewsState((prev) => {
        if (!prev || prev.scope !== scope) return prev;
        return { scope, items: prev.items.filter((v) => v.id !== id) };
      });
    },
    [scope],
  );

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
  const isReportsList = location.pathname === base;
  const activeViewId = isReportsList ? new URLSearchParams(location.search).get("view") : null;
  if (isReportsList && lastReportsSearch[scope] !== location.search) {
    setLastReportsSearch((prev) => ({ ...prev, [scope]: location.search }));
  }
  const rememberedSearch = isReportsList ? location.search : (lastReportsSearch[scope] ?? "");
  // Clicking Reports from another section preserves active triage filters/view;
  // clicking Reports while already on a saved view clearly exits the view.
  const reportsTo = isReportsList && activeViewId ? base : `${base}${rememberedSearch}`;
  const openNewView = () => {
    if (!isReportsList) {
      void navigate(`${base}${rememberedSearch}`);
    }
    setSaveViewScope(scope);
  };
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
    savedViews,
    addSavedView,
    updateSavedView,
    removeSavedView,
    saveViewRequested: saveViewScope === scope,
    clearSaveViewRequest,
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
            to={reportsTo}
            active={isReports && !activeViewId}
            icon={<LayoutGrid />}
            label="Reports"
            count={reportCount}
            preload="Reports"
          />
          {collaborationOn && (reportCount > 0 || pinnedViews.length > 0) && (
            <div className="mb-1 mt-2">
              <div className="flex items-center justify-between py-1 pl-2 pr-1">
                <button
                  type="button"
                  aria-expanded={viewsOpen}
                  onClick={() => setViewsOpen((open) => !open)}
                  className="flex items-center gap-1 rounded text-xs text-muted hover:text-emphasis focus-ring"
                >
                  {viewsOpen ? (
                    <ChevronDown className="size-3 shrink-0" aria-hidden />
                  ) : (
                    <ChevronRight className="size-3 shrink-0" aria-hidden />
                  )}
                  <span>Views</span>
                </button>
                <button
                  type="button"
                  aria-label="New view"
                  onClick={openNewView}
                  className="rounded p-0.5 text-muted hover:bg-interactive-hover hover:text-emphasis focus-ring"
                >
                  <Plus className="size-3.5" aria-hidden />
                </button>
              </div>
              {viewsOpen && pinnedViews.length > 0 && (
                <div className="mt-0.5 flex flex-col gap-0.5 pl-2">
                  {pinnedViews.map((view) => {
                    const viewParams = savedViewFiltersToSearchParams(view.filters, view.id).toString();
                    const viewTo = viewParams ? `${base}?${viewParams}` : `${base}?view=${view.id}`;
                    const viewActive = isReportsList && activeViewId === view.id;
                    return (
                      <Link
                        key={view.id}
                        to={viewTo}
                        aria-current={viewActive ? "page" : undefined}
                        className={cn(
                          "flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-sm focus-ring",
                          viewActive
                            ? "bg-interactive-hover text-emphasis"
                            : "text-muted hover:bg-interactive-hover/60 hover:text-emphasis",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <SavedViewIcon view={view} />
                          <span className="truncate" title={view.name}>
                            {view.name}
                          </span>
                        </span>
                        <span className="shrink-0 text-xs text-muted">
                          {view.visibility === "team" ? "Team" : "Personal"}
                        </span>
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          )}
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
              <MobileTab to={reportsTo} active={isReports} label="Reports" preload="Reports" />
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
