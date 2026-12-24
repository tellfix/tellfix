import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useSession } from "@hono/auth-js/react";
import type { Project, ReceivedInvite, Team } from "@tellfix/shared";

import { SkipLink } from "../components/SkipLink";
import { Wordmark } from "../components/Wordmark";
import { Button } from "../components/ui/button";
import { FormField } from "../components/ui/form-field";
import { Input } from "../components/ui/input";
import { LoadError } from "../components/ui/load-error";
import { Loading } from "../components/ui/loading";
import { StatusBanner } from "../components/ui/status-banner";
import { track } from "../lib/analytics";
import { api, isAuthRedirect } from "../lib/api";
import { consumeInvites, setCachedProjects } from "../lib/boot-cache";
import { landingFor } from "../lib/invites";
import { logout } from "../lib/logout";
import { homeTarget, LAST_PROJECT_KEY } from "../lib/useProject";
import {
  canAdmin,
  createProjectError,
  onboardingTeam,
  OWN_TEAM_HINT,
  PROJECT_NAME_MAX,
  ROLE_LABELS,
} from "../lib/team";
import { LOCALHOST_ORIGIN, normalizeOrigin } from "../lib/utils";
import { useModules } from "../lib/modules";

/** First-run screen: name the project, optionally lock it to a domain. It goes
 *  into a Team the caller administers when they have one with no projects (all
 *  deleted, or joined before it had any); otherwise the API makes them one. */
function Onboarding({ teams }: { teams: Team[] }) {
  const into = onboardingTeam(teams);
  const navigate = useNavigate();
  const [ownTeam, setOwnTeam] = useState(false);
  const [name, setName] = useState("");
  const [domain, setDomain] = useState("");
  const [allowLocalhost, setAllowLocalhost] = useState(false);
  const [busy, setBusy] = useState(false);
  const [domainError, setDomainError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Not one whose plan has ended: it may have projects, only not listed.
  const waitingOn = teams.filter((t) => !t.planEnded);
  const [onlyTeam] = waitingOn;
  if (onlyTeam && !into && !ownTeam) {
    return (
      <div className="flex flex-1 items-center justify-center px-6 py-16">
        <div className="w-full max-w-sm">
          <span className="mx-auto grid h-10 w-10 place-items-center rounded-xl bg-emphasis">
            <span className="h-2.5 w-2.5 rounded-full bg-background" />
          </span>
          <h1 className="mt-6 text-center text-lg font-bold tracking-tight text-emphasis">
            {waitingOn.length === 1 ? `No projects in ${onlyTeam.name} yet` : "No projects in your teams yet"}
          </h1>
          <p className="mt-2 text-center text-sm text-muted">
            Ask a team admin to create the first project. Once it's set up, it will appear here.
          </p>
          <ul className="mt-8 space-y-2">
            {waitingOn.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-3 rounded-xl bg-elevated px-4 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-emphasis" title={t.name}>
                    {t.name}
                  </span>
                  <span className="block truncate text-xs text-muted" title={ROLE_LABELS[t.role]}>
                    {ROLE_LABELS[t.role]}
                  </span>
                </span>
                <Link
                  to={`/teams/${t.id}`}
                  className="shrink-0 text-sm text-emphasis underline underline-offset-4 focus-ring hover:text-default"
                >
                  View team
                </Link>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => setOwnTeam(true)}
            className="mx-auto mt-6 block text-xs text-muted underline underline-offset-4 focus-ring hover:text-emphasis"
          >
            Create a project of your own instead
          </button>
        </div>
      </div>
    );
  }

  async function create(e: React.SubmitEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setError(null);
    const origin = domain.trim() ? normalizeOrigin(domain) : null;
    if (domain.trim() && !origin) {
      setDomainError("Enter a domain like myapp.com, *.myapp.com, or http://localhost:3000");
      return;
    }
    setBusy(true);
    try {
      const allowedOrigins = origin
        ? allowLocalhost && origin !== LOCALHOST_ORIGIN
          ? [origin, LOCALHOST_ORIGIN]
          : [origin]
        : undefined;
      const project = await api.createProject({
        name: name.trim(),
        ...(allowedOrigins ? { allowedOrigins } : {}),
        ...(into ? { teamId: into.id } : {}),
      });
      setCachedProjects([project]);
      track("project_created", { first: true });
      navigate(`/projects/${project.id}`, { replace: true });
    } catch (err) {
      if (!isAuthRedirect(err)) setError(createProjectError(err));
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-1 items-center justify-center px-6 py-16">
      <div className="w-full max-w-sm">
        <span className="mx-auto grid h-10 w-10 place-items-center rounded-xl bg-emphasis">
          <span className="h-2.5 w-2.5 rounded-full bg-background" />
        </span>
        <h1 className="mt-6 text-center text-lg font-bold tracking-tight text-emphasis">
          {into ? `Create a project in ${into.name}` : "Create your project"}
        </h1>
        <p className="mt-2 text-center text-sm text-muted">
          One per site or app. You'll get the install snippet right after.
          {ownTeam && ` ${OWN_TEAM_HINT}`}
        </p>
        <form onSubmit={create} className="mt-8 space-y-3">
          <FormField label="Project name" hideLabel>
            {(control) => (
              <Input
                {...control}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Project name - e.g. Acme Store"
                maxLength={PROJECT_NAME_MAX}
                autoFocus
              />
            )}
          </FormField>
          <FormField
            label="App domain (optional)"
            hideLabel
            error={domainError}
            errorClassName="mt-3 text-center text-sm text-error"
          >
            {(control) => (
              <div className="space-y-3">
                <Input
                  {...control}
                  value={domain}
                  onChange={(e) => {
                    setDomain(e.target.value);
                    setDomainError(null);
                  }}
                  placeholder="Your app's domain (optional) - e.g. myapp.com or *.myapp.com"
                />
                {domain.trim() && (
                  <label className="flex cursor-pointer items-center gap-2 text-sm text-default select-none">
                    <input
                      type="checkbox"
                      checked={allowLocalhost}
                      onChange={(e) => setAllowLocalhost(e.target.checked)}
                      disabled={busy}
                      className="size-4 accent-[var(--bg-brand)]"
                    />
                    Also allow localhost for local testing
                  </label>
                )}
                <Button type="submit" className="w-full" disabled={busy || !name.trim()}>
                  {busy ? "Creating…" : "Create project"}
                </Button>
              </div>
            )}
          </FormField>
          {error && <StatusBanner className="mt-3 text-center text-sm">{error}</StatusBanner>}
        </form>
        {teams.length > 0 && (
          <ul className="mt-10 space-y-1.5 text-center text-xs text-muted">
            {teams.map((t) => (
              <li key={t.id}>
                <Link to={`/teams/${t.id}`} className="text-emphasis underline underline-offset-4">
                  {canAdmin(t.role) ? `Invite teammates to ${t.name}` : `Manage ${t.name}`}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** Invites waiting for the signed-in address, offered before anything else:
 *  someone invited to a Team should not be asked to create a project or pay. */
function PendingInvites({ invites, onSkip }: { invites: ReceivedInvite[]; onSkip: () => void }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function join(invite: ReceivedInvite) {
    setBusy(invite.id);
    setError(null);
    try {
      const { teamId } = await api.acceptInvite(invite.id);
      navigate(await landingFor(teamId), { replace: true });
    } catch (err) {
      if (!isAuthRedirect(err)) setError((err as Error).message);
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-1 items-center justify-center px-6 py-16">
      <div className="w-full max-w-sm">
        <h1 className="text-center text-lg font-bold tracking-tight text-emphasis">
          {invites.length === 1 ? "You're invited to a team" : "You're invited to teams"}
        </h1>
        <ul className="mt-8 space-y-2">
          {invites.map((invite) => (
            <li key={invite.id} className="flex items-center gap-3 rounded-xl bg-elevated px-4 py-3">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-emphasis" title={invite.teamName}>
                  {invite.teamName}
                </span>
                <span
                  className="block truncate text-xs text-muted"
                  title={`${ROLE_LABELS[invite.role]}${invite.invitedBy ? `, invited by ${invite.invitedBy}` : ""}`}
                >
                  {ROLE_LABELS[invite.role]}
                  {invite.invitedBy ? `, invited by ${invite.invitedBy}` : ""}
                </span>
              </span>
              <Button size="sm" disabled={busy !== null} onClick={() => void join(invite)}>
                {busy === invite.id ? "Joining…" : "Join"}
              </Button>
            </li>
          ))}
        </ul>
        {error && <StatusBanner className="mt-3 text-center text-sm">{error}</StatusBanner>}
        <button
          type="button"
          onClick={onSkip}
          className="mx-auto mt-6 block rounded-sm text-xs text-muted focus-ring hover:text-emphasis"
        >
          Not now
        </button>
      </div>
    </div>
  );
}

/** `/` - offers pending invites, else forwards to the last-used project;
 *  shows onboarding when there are none. */
export function Home() {
  const navigate = useNavigate();
  const { data: session } = useSession();
  const [invites, setInvites] = useState<ReceivedInvite[] | null>(null);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [teams, setTeams] = useState<Team[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const teamsOn = useModules().has("teams");

  // Invites first: they sit outside the paywall, and listing projects would
  // send someone with no plan of their own to checkout before they could join.
  useEffect(() => {
    let cancelled = false;
    // Without Teams there is nothing to be invited to.
    (teamsOn ? consumeInvites() : Promise.resolve([]))
      .then((next) => {
        if (!cancelled) setInvites(next);
      })
      .catch((e: Error) => {
        if (!cancelled && !isAuthRedirect(e)) setInvites([]);
      });
    return () => {
      cancelled = true;
    };
  }, [teamsOn]);

  useEffect(() => {
    if (!invites || invites.length > 0) return;
    let cancelled = false;
    // Teams too: one may have no projects, and only these show it.
    Promise.all([api.listProjects(), teamsOn ? api.listTeams() : []])
      .then(([nextProjects, nextTeams]) => {
        if (cancelled) return;
        setCachedProjects(nextProjects);
        setTeams(nextTeams);
        setProjects(nextProjects);
      })
      .catch((e: Error) => {
        // A 401/402 is already navigating away; rendering it just flashes a
        // red banner over a page that is about to be replaced.
        if (!cancelled && !isAuthRedirect(e)) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [invites, teamsOn, attempt]);

  const retry = () => {
    setError(null);
    setAttempt((n) => n + 1);
  };

  useEffect(() => {
    if (!projects) return;
    const to = homeTarget(projects, localStorage.getItem(LAST_PROJECT_KEY));
    if (to) navigate(to, { replace: true });
  }, [projects, navigate]);

  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <SkipLink />
      <header>
        <div className="mx-auto flex h-14 w-full max-w-2xl items-center justify-between px-4 sm:px-6">
          <Wordmark />
          <div className="flex items-center gap-3">
            {session?.user && (
              <span className="hidden items-center gap-2 sm:flex">
                {session.user.image && (
                  <img src={session.user.image} alt="" referrerPolicy="no-referrer" className="size-6 rounded-full" />
                )}
                <span className="text-xs text-muted">{session.user.name ?? session.user.email}</span>
              </span>
            )}
            <Button variant="ghost" size="sm" onClick={() => void logout()}>
              Sign out
            </Button>
          </div>
        </div>
      </header>

      <main id="main-content" tabIndex={-1} className="flex min-h-0 flex-1 flex-col focus-ring-none">
        {error ? (
          <LoadError variant="page" message={error} onRetry={retry} className="min-h-0 flex-1" />
        ) : invites && invites.length > 0 ? (
          <PendingInvites invites={invites} onSkip={() => setInvites([])} />
        ) : projects?.length === 0 ? (
          <Onboarding teams={teams} />
        ) : (
          <div className="flex flex-1 items-center justify-center">
            <Loading />
          </div>
        )}
      </main>
    </div>
  );
}
