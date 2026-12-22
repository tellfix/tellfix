import { useEffect, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import { useSession } from "@hono/auth-js/react";
import type {
  CreatedInvite,
  InviteRole,
  Project,
  ProjectTeam,
  TeamInvite,
  TeamMember,
  TeamRole,
} from "@tellfix/shared";

import { CopyButton } from "../components/CopyButton";
import { SettingsListCard, SettingsPage, SettingsSection, StandaloneSettingsShell } from "../components/SettingsLayout";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { FormField } from "../components/ui/form-field";
import { Input } from "../components/ui/input";
import { LoadError } from "../components/ui/load-error";
import { Select } from "../components/ui/select";
import { StatusBanner } from "../components/ui/status-banner";
import { Loading } from "../components/ui/loading";
import { track } from "../lib/analytics";
import { api, isAuthRedirect } from "../lib/api";
import { forgetProjects, setCachedProjects } from "../lib/boot-cache";
import { assignableRoles, canAdmin, inviteExpired, mayManage, ROLE_HINTS, ROLE_LABELS } from "../lib/team";
import { LAST_PROJECT_KEY, useProject } from "../lib/useProject";
import { usePageTitle } from "../lib/page-title";
import { LOCALHOST_ORIGIN, normalizeOrigin, timeAgo, userInitial } from "../lib/utils";

const selectClass =
  "h-8 rounded-md border border-interactive px-2 text-xs text-emphasis focus-ring disabled:opacity-50 data-[state=open]:ring-[3px] data-[state=open]:ring-focus";

function Avatar({ member }: { member: TeamMember }) {
  if (member.image) {
    return (
      <img src={member.image} alt="" referrerPolicy="no-referrer" className="size-8 shrink-0 rounded-lg object-cover" />
    );
  }
  return (
    <span
      aria-hidden
      className="grid size-8 shrink-0 place-items-center rounded-lg bg-interactive-hover text-sm text-emphasis"
    >
      {userInitial(member.name, member.email)}
    </span>
  );
}

function TeamName({
  teamId,
  name,
  editable,
  onRenamed,
}: {
  teamId: string;
  name: string;
  editable: boolean;
  onRenamed: (name: string) => void;
}) {
  const [value, setValue] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!editable) {
    return <div className="rounded-xl bg-elevated px-4 py-3 text-sm text-emphasis">{name}</div>;
  }

  async function save(e: React.SubmitEvent) {
    e.preventDefault();
    if (!value.trim() || value.trim() === name) return;
    setBusy(true);
    setError(null);
    try {
      onRenamed((await api.renameTeam(teamId, value.trim())).name);
    } catch (err) {
      if (!isAuthRedirect(err)) setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save}>
      <FormField label="Team name" hideLabel error={error}>
        {(control) => (
          <div className="flex items-center gap-2">
            <Input
              {...control}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              maxLength={100}
              disabled={busy}
            />
            <Button type="submit" variant="secondary" disabled={busy || !value.trim() || value.trim() === name}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </div>
        )}
      </FormField>
    </form>
  );
}

function InviteForm({ teamId, onInvited }: { teamId: string; onInvited: (created: CreatedInvite) => void }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<InviteRole>("member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<CreatedInvite | null>(null);

  async function invite(e: React.SubmitEvent) {
    e.preventDefault();
    if (!email.trim()) return;
    setBusy(true);
    setError(null);
    setSent(null);
    try {
      const created = await api.createInvite(teamId, email.trim(), role);
      setSent(created);
      setEmail("");
      onInvited(created);
    } catch (err) {
      if (!isAuthRedirect(err)) setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      <form onSubmit={invite}>
        <FormField label="Email address" hideLabel error={error}>
          {(control) => (
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                {...control}
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  // "Invite emailed to …" was about the last address
                  setSent(null);
                }}
                placeholder="teammate@company.com"
                disabled={busy}
              />
              <Select
                value={role}
                onValueChange={(v) => setRole(v === "admin" ? "admin" : "member")}
                disabled={busy}
                aria-label="Role"
                align="end"
                className="h-10 rounded-lg border border-interactive px-3 text-sm text-emphasis focus-ring data-[state=open]:ring-[3px] data-[state=open]:ring-focus"
                options={[
                  { value: "member", label: "Member" },
                  { value: "admin", label: "Admin" },
                ]}
              />
              <Button type="submit" disabled={busy || !email.trim()}>
                {busy ? "Inviting…" : "Invite"}
              </Button>
            </div>
          )}
        </FormField>
      </form>
      {sent &&
        (sent.emailed ? (
          <StatusBanner variant="status" className="mt-3 text-sm">
            Invite emailed to {sent.invite.email}.
          </StatusBanner>
        ) : (
          <div className="mt-3 space-y-2">
            <StatusBanner variant="status" className="text-sm">
              This deployment doesn't send email. Send {sent.invite.email} this link. Only that address can use it.
            </StatusBanner>
            <div className="flex items-center justify-between gap-3 rounded-lg bg-interactive-hover px-3 py-2">
              <code className="truncate text-xs text-default">{sent.invite.url}</code>
              <CopyButton text={sent.invite.url} label="Copy link" />
            </div>
          </div>
        ))}
    </div>
  );
}

function TeamProjectForm({ teamId, onCreated }: { teamId: string; onCreated: (project: Project) => void }) {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [domain, setDomain] = useState("");
  const [allowLocalhost, setAllowLocalhost] = useState(false);
  const [busy, setBusy] = useState(false);
  const [domainError, setDomainError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function create(e: React.SubmitEvent) {
    e.preventDefault();
    if (!name.trim() || busy) return;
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
        teamId,
        ...(allowedOrigins ? { allowedOrigins } : {}),
      });
      track("project_created", { first: false });
      onCreated(project);
      navigate(`/projects/${project.id}`);
    } catch (err) {
      if (!isAuthRedirect(err)) setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="mt-3 rounded-xl bg-elevated px-4 py-3.5">
      <form onSubmit={create} className="space-y-3">
        <p className="text-sm font-bold text-emphasis">New project</p>
        <FormField label="Project name" className="space-y-1" labelClassName="block text-xs text-muted">
          {(control) => (
            <Input
              {...control}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Project name - e.g. Acme Store"
              disabled={busy}
            />
          )}
        </FormField>
        <FormField
          label="Domain (optional)"
          className="space-y-1"
          labelClassName="block text-xs text-muted"
          error={domainError}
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
                placeholder="myapp.com or *.myapp.com"
                disabled={busy}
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
              <Button type="submit" disabled={busy || !name.trim()}>
                {busy ? "Creating…" : "Create project"}
              </Button>
            </div>
          )}
        </FormField>
        {error && <StatusBanner className="text-sm">{error}</StatusBanner>}
      </form>
    </div>
  );
}

/** The Team page, for whichever Team it is given. */
function TeamSettings({
  team,
  projects,
  projectsError,
  onRetryProjects,
  onRenamed,
  onProjectCreated,
}: {
  team: ProjectTeam;
  projects: Project[] | null;
  projectsError?: string | null;
  onRetryProjects?: () => void;
  onRenamed: (name: string) => void;
  onProjectCreated: (project: Project) => void;
}) {
  const { data: session } = useSession();
  const [members, setMembers] = useState<TeamMember[] | null>(null);
  const [invites, setInvites] = useState<TeamInvite[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  const teamId = team.id;
  const actor = team.role;
  const admin = canAdmin(actor);

  useEffect(() => {
    let cancelled = false;
    Promise.all([api.listMembers(teamId), admin ? api.listInvites(teamId) : Promise.resolve([])])
      .then(([nextMembers, nextInvites]) => {
        if (cancelled) return;
        setMembers(nextMembers);
        setInvites(nextInvites);
        setError(null);
      })
      .catch((e: Error) => {
        if (!cancelled && !isAuthRedirect(e)) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [teamId, admin, reload]);

  const myEmail = session?.user?.email?.toLowerCase();

  async function run(key: string, action: () => Promise<unknown>) {
    setBusy(key);
    setActionError(null);
    try {
      await action();
      setReload((n) => n + 1);
    } catch (err) {
      if (!isAuthRedirect(err)) setActionError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function leave(userId: string) {
    if (!window.confirm(`Leave ${team.name}? You'll lose access to its projects.`)) return;
    setBusy(`remove:${userId}`);
    setActionError(null);
    try {
      await api.removeMember(teamId, userId);
      localStorage.removeItem(LAST_PROJECT_KEY);
      // A full load, so the project list is fetched again without this Team.
      // Stays busy: the buttons of a Team they've left mustn't come back
      // while the page goes.
      window.location.assign("/");
    } catch (err) {
      if (!isAuthRedirect(err)) setActionError((err as Error).message);
      setBusy(null);
    }
  }

  return (
    <SettingsPage
      title="Team"
      subtitle={`Everyone here sees every project in ${team.name} and the reports they receive.`}
    >
      <SettingsSection label="Name" hint="Shown to everyone in the team.">
        <TeamName key={team.name} teamId={teamId} name={team.name} editable={admin} onRenamed={onRenamed} />
      </SettingsSection>

      <SettingsSection
        label="Projects"
        hint={admin ? "Projects in this team. Create one to get an install snippet." : "Projects in this team."}
      >
        <SettingsListCard
          loading={projects === null && !projectsError}
          error={projectsError}
          onRetry={onRetryProjects}
          empty={projects?.length === 0}
          emptyText="No projects yet."
        >
          {projects?.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <span className="min-w-0 flex-1">
                <Link
                  to={`/projects/${p.id}`}
                  className="block truncate text-sm text-emphasis underline underline-offset-4 focus-ring hover:text-default"
                >
                  {p.name}
                </Link>
                {p.allowedOrigins.length > 0 && (
                  <span className="block truncate text-xs text-muted">{p.allowedOrigins.join(", ")}</span>
                )}
              </span>
            </li>
          ))}
        </SettingsListCard>
        {admin && <TeamProjectForm teamId={teamId} onCreated={onProjectCreated} />}
      </SettingsSection>

      {admin && (
        <SettingsSection
          label="Invite"
          hint={`They join when they sign in with the address you invite. ${ROLE_LABELS.member}: ${ROLE_HINTS.member.toLowerCase()}. ${ROLE_LABELS.admin}: ${ROLE_HINTS.admin.toLowerCase()}.`}
        >
          <InviteForm teamId={teamId} onInvited={() => setReload((n) => n + 1)} />
        </SettingsSection>
      )}

      <SettingsSection
        label="Members"
        hint={admin ? "Change what people can do, or remove them." : "Who's in this team."}
      >
        <SettingsListCard
          loading={!members}
          error={error}
          onRetry={() => {
            setError(null);
            setReload((n) => n + 1);
          }}
          actionError={actionError}
        >
          {members?.map((m) => {
            const self = m.email.toLowerCase() === myEmail;
            // The API refuses to leave a Team without an Owner, so the
            // last one is not offered the button.
            const lastOwner = m.role === "owner" && members.filter((o) => o.role === "owner").length === 1;
            const roles = self ? [] : assignableRoles(actor, m.role);
            return (
              <li key={m.userId} className="flex items-center gap-3 px-4 py-3">
                <Avatar member={m} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-emphasis">
                    {m.name?.trim() || m.email}
                    {self && <span className="ml-1.5 text-xs text-muted">(you)</span>}
                  </span>
                  {m.name?.trim() && <span className="block truncate text-xs text-muted">{m.email}</span>}
                </span>
                {roles.length > 0 ? (
                  <Select
                    value={m.role}
                    disabled={busy !== null}
                    aria-label={`Role for ${m.email}`}
                    align="end"
                    onValueChange={(v) => {
                      const next = roles.find((r) => r === v);
                      if (next) void run(`role:${m.userId}`, () => api.setMemberRole(teamId, m.userId, next));
                    }}
                    className={selectClass}
                    options={roles.map((r: TeamRole) => ({ value: r, label: ROLE_LABELS[r] }))}
                  />
                ) : (
                  <Badge>{ROLE_LABELS[m.role]}</Badge>
                )}
                {self
                  ? !lastOwner && (
                      <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void leave(m.userId)}>
                        Leave
                      </Button>
                    )
                  : mayManage(actor, m.role) && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy !== null}
                        className="text-error hover:text-error"
                        onClick={() => {
                          if (window.confirm(`Remove ${m.email} from ${team.name}?`)) {
                            void run(`remove:${m.userId}`, () => api.removeMember(teamId, m.userId));
                          }
                        }}
                      >
                        Remove
                      </Button>
                    )}
              </li>
            );
          })}
        </SettingsListCard>
      </SettingsSection>

      {admin && invites.length > 0 && (
        <SettingsSection label="Pending invites" hint="Waiting for these addresses to sign in and accept.">
          <SettingsListCard>
            {invites.map((invite) => {
              const expired = inviteExpired(invite.expiresAt);
              return (
                <li key={invite.id} className="flex flex-wrap items-center gap-2 px-4 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-emphasis">{invite.email}</span>
                    <span className="block text-xs text-muted">
                      {ROLE_LABELS[invite.role]} · invited {timeAgo(invite.createdAt)}
                    </span>
                  </span>
                  {expired ? (
                    <Badge variant="error">Expired</Badge>
                  ) : (
                    <CopyButton text={invite.url} label="Copy link" />
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() =>
                      void run(`resend:${invite.id}`, () => api.createInvite(teamId, invite.email, invite.role))
                    }
                  >
                    {expired ? "Renew" : "Resend"}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy !== null}
                    className="text-error hover:text-error"
                    onClick={() => void run(`revoke:${invite.id}`, () => api.revokeInvite(teamId, invite.id))}
                  >
                    Revoke
                  </Button>
                </li>
              );
            })}
          </SettingsListCard>
        </SettingsSection>
      )}
    </SettingsPage>
  );
}

/** `/projects/:projectId/team` - the Team of the project being viewed. */
export function Team() {
  const { project, projects, addProject, setTeamName } = useProject();
  usePageTitle(project ? `Team · ${project.team.name}` : null);
  // The all view spans Teams, so has no one Team to show.
  if (!project) return <Navigate to="/projects/all" replace />;
  const teamProjects = projects.filter((p) => p.team.id === project.team.id);
  return (
    <TeamSettings
      key={project.team.id}
      team={project.team}
      projects={teamProjects}
      onRenamed={(name) => setTeamName(project.team.id, name)}
      onProjectCreated={(created) => addProject?.(created)}
    />
  );
}

/** `/teams/:teamId` - a Team reached without one of its projects: one with
 *  none yet, or none left, which the project pages cannot reach. */
export function StandaloneTeam() {
  const { teamId } = useParams<{ teamId: string }>();
  const [team, setTeam] = useState<ProjectTeam | null>();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [projectsAttempt, setProjectsAttempt] = useState(0);
  usePageTitle(team ? `Team · ${team.name}` : null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api
      .listTeams()
      .then((teams) => {
        if (!cancelled) setTeam(teams.find((t) => t.id === teamId) ?? null);
      })
      .catch((e: Error) => {
        if (!cancelled && !isAuthRedirect(e)) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [teamId, attempt]);

  useEffect(() => {
    if (!team) return;
    let cancelled = false;
    api
      .listProjects()
      .then((nextProjects) => {
        if (!cancelled) {
          setProjects(nextProjects);
          setProjectsError(null);
        }
      })
      .catch((e: Error) => {
        if (!cancelled && !isAuthRedirect(e)) setProjectsError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [team, projectsAttempt]);

  const retry = () => {
    setError(null);
    setAttempt((n) => n + 1);
  };

  const retryProjects = () => {
    setProjectsError(null);
    setProjectsAttempt((n) => n + 1);
  };

  const teamProjects = team && projects ? projects.filter((p) => p.team.id === team.id) : null;

  return (
    <StandaloneSettingsShell>
      {error ? (
        <LoadError variant="page" message={error} onRetry={retry} className="min-h-0 flex-1" />
      ) : team === undefined ? (
        <div className="grid flex-1 place-items-center">
          <Loading />
        </div>
      ) : team === null ? (
        <p className="p-8 text-center text-sm text-default">This team doesn't exist, or you're not in it.</p>
      ) : (
        <TeamSettings
          key={team.id}
          team={team}
          projects={teamProjects}
          projectsError={projectsError}
          onRetryProjects={retryProjects}
          onRenamed={(name) => {
            // the projects' copy of the Team's name, kept for the project pages
            forgetProjects();
            setTeam({ ...team, name });
          }}
          onProjectCreated={(created) => {
            if (projects) setCachedProjects([created, ...projects]);
            else forgetProjects();
          }}
        />
      )}
    </StandaloneSettingsShell>
  );
}
