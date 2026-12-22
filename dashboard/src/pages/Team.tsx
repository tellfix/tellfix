import { useEffect, useState } from "react";
import { Navigate, useParams } from "react-router";
import { useSession } from "@hono/auth-js/react";
import type { CreatedInvite, InviteRole, ProjectTeam, TeamInvite, TeamMember, TeamRole } from "@tellfix/shared";

import { ConfirmDeleteDialog } from "../components/ConfirmDeleteDialog";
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
import { api, isAuthRedirect } from "../lib/api";
import { forgetProjects } from "../lib/boot-cache";
import { assignableRoles, canAdmin, inviteExpired, mayManage, ROLE_HINTS, ROLE_LABELS } from "../lib/team";
import { LAST_PROJECT_KEY, useProject } from "../lib/useProject";
import { usePageTitle } from "../lib/page-title";
import { timeAgo, userInitial } from "../lib/utils";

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

/** The Team page, for whichever Team it is given. */
function TeamSettings({ team, onRenamed }: { team: ProjectTeam; onRenamed: (name: string) => void }) {
  const { data: session } = useSession();
  const [members, setMembers] = useState<TeamMember[] | null>(null);
  const [invites, setInvites] = useState<TeamInvite[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [pendingRevoke, setPendingRevoke] = useState<TeamInvite | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);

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

  async function confirmRevokeInvite() {
    if (!pendingRevoke) return;
    const target = pendingRevoke;
    setBusy(`revoke:${target.id}`);
    setRevokeError(null);
    try {
      await api.revokeInvite(teamId, target.id);
      setPendingRevoke(null);
      setReload((n) => n + 1);
    } catch (err) {
      if (!isAuthRedirect(err)) setRevokeError((err as Error).message);
    } finally {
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
                    onClick={() => {
                      setRevokeError(null);
                      setPendingRevoke(invite);
                    }}
                  >
                    Revoke
                  </Button>
                </li>
              );
            })}
          </SettingsListCard>
        </SettingsSection>
      )}
      <ConfirmDeleteDialog
        open={pendingRevoke !== null}
        title={pendingRevoke ? `Revoke invite for ${pendingRevoke.email}?` : ""}
        description={
          pendingRevoke
            ? `The invite link sent to ${pendingRevoke.email} will stop working immediately. You can send a new invite later if needed.`
            : ""
        }
        confirmLabel="Revoke invite"
        busyLabel="Revoking…"
        busy={pendingRevoke !== null && busy === `revoke:${pendingRevoke.id}`}
        error={revokeError}
        onCancel={() => {
          setPendingRevoke(null);
          setRevokeError(null);
        }}
        onConfirm={() => void confirmRevokeInvite()}
      />
    </SettingsPage>
  );
}

/** `/projects/:projectId/team` - the Team of the project being viewed. */
export function Team() {
  const { project, setTeamName } = useProject();
  usePageTitle(project ? `Team · ${project.team.name}` : null);
  // The all view spans Teams, so has no one Team to show.
  if (!project) return <Navigate to="/projects/all" replace />;
  return (
    <TeamSettings key={project.team.id} team={project.team} onRenamed={(name) => setTeamName(project.team.id, name)} />
  );
}

/** `/teams/:teamId` - a Team reached without one of its projects: one with
 *  none yet, or none left, which the project pages cannot reach. */
export function StandaloneTeam() {
  const { teamId } = useParams<{ teamId: string }>();
  const [team, setTeam] = useState<ProjectTeam | null>();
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

  const retry = () => {
    setError(null);
    setAttempt((n) => n + 1);
  };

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
          key={team.name}
          team={team}
          onRenamed={(name) => {
            // the projects' copy of the Team's name, kept for the project pages
            forgetProjects();
            setTeam({ ...team, name });
          }}
        />
      )}
    </StandaloneSettingsShell>
  );
}
