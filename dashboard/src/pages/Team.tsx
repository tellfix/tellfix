import { useEffect, useId, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import { useSession } from "@hono/auth-js/react";
import type {
  BatchInviteResult,
  CreatedTeamInviteLink,
  InviteRole,
  Project,
  ProjectTeam,
  TeamInvite,
  TeamInviteLink,
  TeamMember,
  TeamRole,
} from "@tellfix/shared";

import { ConfirmDialog } from "../components/ConfirmDialog";
import { useConfirm } from "../components/confirm-context";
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
import {
  assignableRoles,
  canAdmin,
  createProjectError,
  DEFAULT_INVITE_LINK_EXPIRY,
  INVITE_LINK_EXPIRY_OPTIONS,
  INVITE_LINK_STATUS_LABELS,
  inviteExpired,
  inviteLinkStatus,
  MAX_BATCH_INVITES,
  mayManage,
  PROJECT_NAME_MAX,
  parseInviteEmails,
  ROLE_HINTS,
  ROLE_LABELS,
} from "../lib/team";
import { expiresInDays } from "../lib/tokens";
import { LAST_PROJECT_KEY, useProject } from "../lib/useProject";
import { usePageTitle } from "../lib/page-title";
import { LOCALHOST_ORIGIN, normalizeOrigin, timeAgo, userInitial } from "../lib/utils";

const selectClass = "h-8 rounded-md border border-interactive px-2 text-xs text-emphasis";

const formSelectClass = "h-10 rounded-lg border border-interactive px-3 text-sm text-emphasis";

const LINK_BADGE_VARIANTS = {
  active: "default",
  expired: "error",
  revoked: "strong",
  exhausted: "strong",
} as const;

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

type FailedInvite = Exclude<BatchInviteResult, { status: "invited" | "already_member" }>;

function notInvited(result: BatchInviteResult): result is FailedInvite {
  return result.status !== "invited" && result.status !== "already_member";
}

function BatchInviteSummary({ results }: { results: BatchInviteResult[] }) {
  const invited = results.filter((r) => r.status === "invited");
  const emailedCount = invited.filter((r) => r.emailed).length;
  const manualLinks = invited.filter((r) => !r.emailed);
  const skipped = results.filter((r) => r.status === "already_member");
  const failed = results.filter(notInvited);

  const parts: string[] = [];
  if (emailedCount > 0) parts.push(`${emailedCount} ${emailedCount === 1 ? "invite" : "invites"} emailed`);
  if (manualLinks.length > 0) {
    parts.push(`${manualLinks.length} ${manualLinks.length === 1 ? "invite" : "invites"} created, not emailed`);
  }
  if (skipped.length > 0) parts.push(`${skipped.length} already in team`);
  if (failed.length > 0) parts.push(`${failed.length} failed`);

  const variant = invited.length === 0 && failed.length > 0 ? "error" : "status";

  return (
    <div className="mt-3 space-y-2">
      <StatusBanner variant={variant} className="text-sm">
        {parts.join(" · ")}.
      </StatusBanner>
      {skipped.length > 0 && (
        <p className="text-xs text-muted">Already in team: {skipped.map((r) => r.email).join(", ")}</p>
      )}
      {failed.length > 0 && (
        <ul className="space-y-1 text-xs text-error">
          {failed.map((r) => (
            <li key={`${r.status}:${r.email}`}>
              {r.email || "(blank)"}: {r.error}
            </li>
          ))}
        </ul>
      )}
      {manualLinks.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs text-muted">Share each link directly. Only the invited address can use it.</p>
          {manualLinks.map((r) => (
            <div
              key={r.invite.id}
              className="flex items-center justify-between gap-3 rounded-lg bg-interactive-hover px-3 py-2"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-bold text-emphasis" title={r.invite.email}>
                  {r.invite.email}
                </span>
                <code className="block truncate text-xs text-default" title={r.invite.url}>
                  {r.invite.url}
                </code>
              </span>
              <CopyButton text={r.invite.url} label="Copy link" />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function InviteForm({ teamId, onInvited }: { teamId: string; onInvited: () => void }) {
  const [rawEmails, setRawEmails] = useState("");
  const [role, setRole] = useState<InviteRole>("member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<BatchInviteResult[] | null>(null);

  const parsed = parseInviteEmails(rawEmails);

  async function invite(e: React.SubmitEvent) {
    e.preventDefault();
    if (parsed.length === 0) return;
    if (parsed.length > MAX_BATCH_INVITES) {
      setError(`You can invite up to ${MAX_BATCH_INVITES} addresses at a time.`);
      return;
    }
    setBusy(true);
    setError(null);
    setResults(null);
    try {
      const response = await api.createInvitesBatch(teamId, parsed, role);
      setResults(response.results);
      // What failed stays, to correct or try again.
      setRawEmails(
        response.results
          .filter(notInvited)
          .map((r) => r.email)
          .join("\n"),
      );
      if (response.results.some((r) => r.status === "invited")) onInvited();
    } catch (err) {
      if (!isAuthRedirect(err)) setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      <form onSubmit={invite} className="space-y-2.5">
        <FormField label="Email addresses" hideLabel error={error}>
          {(control) => (
            <textarea
              {...control}
              rows={3}
              value={rawEmails}
              onChange={(e) => {
                setRawEmails(e.target.value);
                setError(null);
                setResults(null);
              }}
              placeholder="teammate@company.com, alex@company.com&#10;Separate multiple addresses with commas, semicolons, or new lines"
              disabled={busy}
              className="w-full min-w-0 rounded-lg border border-interactive bg-transparent px-3 py-2 text-sm text-emphasis placeholder:text-muted focus-ring aria-invalid:border-error disabled:cursor-not-allowed disabled:border-default disabled:bg-elevated disabled:text-muted"
            />
          )}
        </FormField>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <span className="text-xs text-muted">
            {parsed.length > 0
              ? `${parsed.length} ${parsed.length === 1 ? "address" : "addresses"} ready (up to ${MAX_BATCH_INVITES})`
              : `Up to ${MAX_BATCH_INVITES} addresses at once`}
          </span>
          <div className="flex items-center gap-2">
            <Select
              value={role}
              onValueChange={(v) => setRole(v === "admin" ? "admin" : "member")}
              disabled={busy}
              aria-label="Role"
              align="end"
              className={formSelectClass}
              options={[
                { value: "member", label: "Member" },
                { value: "admin", label: "Admin" },
              ]}
            />
            <Button type="submit" disabled={busy || parsed.length === 0}>
              {busy ? "Inviting…" : parsed.length > 1 ? `Invite (${parsed.length})` : "Invite"}
            </Button>
          </div>
        </div>
      </form>
      {results && <BatchInviteSummary results={results} />}
    </div>
  );
}

function inviteLinkUsage(link: TeamInviteLink): string {
  return link.maxUses === null
    ? `${link.useCount} ${link.useCount === 1 ? "use" : "uses"}`
    : `${link.useCount} / ${link.maxUses} uses`;
}

function inviteLinkExpiry(link: TeamInviteLink): string {
  if (!link.expiresAt) return "no expiry";
  const date = new Date(link.expiresAt).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return inviteExpired(link.expiresAt) ? `expired ${date}` : `expires ${date}`;
}

function inviteLinkDetail(link: TeamInviteLink): string {
  return [`created ${timeAgo(link.createdAt)}`, inviteLinkUsage(link), inviteLinkExpiry(link)].join(" · ");
}

function ShareableInviteLinks({
  teamId,
  teamName,
  links,
  loadError,
  actionError,
  busy,
  onRetry,
  onCreated,
  onRevoke,
  onActionError,
}: {
  teamId: string;
  teamName: string;
  links: TeamInviteLink[];
  loadError: string | null;
  actionError: string | null;
  busy: string | null;
  onRetry: () => void;
  onCreated: () => void;
  onRevoke: (linkId: string) => Promise<void>;
  onActionError: (error: string | null) => void;
}) {
  const [expiry, setExpiry] = useState<string>(DEFAULT_INVITE_LINK_EXPIRY);
  const [maxUsesInput, setMaxUsesInput] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedTeamInviteLink | null>(null);
  const [pendingRevoke, setPendingRevoke] = useState<TeamInviteLink | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const errorId = useId();
  // Revoked since, or stopped by a removal: no longer worth copying.
  const shown = links.some((l) => l.id === created?.id && inviteLinkStatus(l) !== "active") ? null : created;

  async function confirmRevokeLink() {
    if (!pendingRevoke) return;
    const target = pendingRevoke;
    setRevokeError(null);
    try {
      await onRevoke(target.id);
      setPendingRevoke(null);
    } catch (err) {
      if (!isAuthRedirect(err)) setRevokeError((err as Error).message);
    }
  }

  async function create(e: React.SubmitEvent) {
    e.preventDefault();
    const trimmedMax = maxUsesInput.trim();
    let maxUses: number | null = null;
    if (trimmedMax !== "") {
      const n = Number(trimmedMax);
      if (!Number.isInteger(n) || n < 1 || n > 1000) {
        setError("Max uses must be a whole number between 1 and 1000.");
        return;
      }
      maxUses = n;
    }
    setCreating(true);
    setError(null);
    onActionError(null);
    try {
      const next = await api.createTeamInviteLink(teamId, {
        expiresInDays: expiresInDays(expiry),
        maxUses,
      });
      setCreated(next);
      setMaxUsesInput("");
      onCreated();
    } catch (err) {
      if (!isAuthRedirect(err)) setError((err as Error).message);
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="space-y-2.5">
      <div className="rounded-xl bg-elevated px-4 py-3.5">
        <form onSubmit={create} className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <FormField
            label="Link expiry"
            labelClassName="mb-1 text-xs text-muted"
            describedBy={error ? errorId : undefined}
          >
            {(control, ids) => (
              <Select
                {...control}
                aria-labelledby={ids.labelId}
                value={expiry}
                onValueChange={(next) => {
                  setExpiry(next);
                  setError(null);
                }}
                disabled={creating}
                align="start"
                className={`${formSelectClass} w-full sm:w-auto`}
                options={[...INVITE_LINK_EXPIRY_OPTIONS]}
              />
            )}
          </FormField>
          <FormField
            label="Max uses"
            labelClassName="mb-1 text-xs text-muted"
            invalid={Boolean(error)}
            describedBy={error ? errorId : undefined}
          >
            {(control) => (
              <Input
                {...control}
                type="number"
                min={1}
                max={1000}
                value={maxUsesInput}
                onChange={(e) => {
                  setMaxUsesInput(e.target.value);
                  setError(null);
                }}
                placeholder="Optional"
                aria-label="Max uses"
                disabled={creating}
                className="sm:w-44"
              />
            )}
          </FormField>
          <Button type="submit" disabled={creating} className="sm:ml-auto">
            {creating ? "Creating…" : "Create link"}
          </Button>
        </form>
        {error && (
          <StatusBanner id={errorId} className="mt-2.5 text-xs">
            {error}
          </StatusBanner>
        )}
        {shown && (
          <div className="mt-3 space-y-2">
            <StatusBanner variant="status" className="text-sm">
              Copy this link now. It is not shown again. Anyone signed in with it can join as{" "}
              {ROLE_LABELS[shown.role].toLowerCase()}.
            </StatusBanner>
            <div className="flex items-center justify-between gap-3 rounded-lg bg-interactive-hover px-3 py-2">
              <code className="truncate text-xs text-default" aria-label="New shareable invite link" title={shown.url}>
                {shown.url}
              </code>
              <CopyButton text={shown.url} label="Copy link" />
            </div>
          </div>
        )}
      </div>

      {(links.length > 0 || loadError) && (
        <SettingsListCard error={loadError} onRetry={onRetry} actionError={pendingRevoke ? null : actionError}>
          {links.map((link) => {
            const status = inviteLinkStatus(link);
            const title = `${ROLE_LABELS[link.role]} link`;
            const detail = inviteLinkDetail(link);
            return (
              <li key={link.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-emphasis" title={title}>
                    {title}
                  </span>
                  <span className="block truncate text-xs tabular-nums text-muted" title={detail}>
                    {detail}
                  </span>
                </span>
                <Badge variant={LINK_BADGE_VARIANTS[status]}>{INVITE_LINK_STATUS_LABELS[status]}</Badge>
                {status === "active" && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy !== null}
                    className="text-error hover:text-error"
                    onClick={() => {
                      setRevokeError(null);
                      setPendingRevoke(link);
                    }}
                  >
                    Revoke
                  </Button>
                )}
              </li>
            );
          })}
        </SettingsListCard>
      )}

      <ConfirmDialog
        open={pendingRevoke !== null}
        title="Revoke shareable link?"
        description={
          pendingRevoke
            ? `Anyone using this ${ROLE_LABELS[pendingRevoke.role]} link (${inviteLinkUsage(pendingRevoke)}, ${inviteLinkExpiry(pendingRevoke)}) will no longer be able to join ${teamName}. This cannot be undone.`
            : ""
        }
        confirmLabel="Revoke link"
        busyLabel="Revoking…"
        busy={pendingRevoke !== null && busy === `revoke-link:${pendingRevoke.id}`}
        error={revokeError}
        onCancel={() => {
          if (revokeError) onActionError(revokeError);
          setPendingRevoke(null);
          setRevokeError(null);
        }}
        onConfirm={() => void confirmRevokeLink()}
      />
    </div>
  );
}

function TeamProjectForm({ teamId, onCreated }: { teamId: string; onCreated: (project: Project) => void }) {
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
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
      if (!isAuthRedirect(err)) setError(createProjectError(err));
      setBusy(false);
    }
  }

  if (!adding) {
    return (
      <Button variant="outline" size="sm" className="mt-3" onClick={() => setAdding(true)}>
        New project
      </Button>
    );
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
              maxLength={PROJECT_NAME_MAX}
              autoFocus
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
              <div className="flex gap-2">
                <Button type="submit" disabled={busy || !name.trim()}>
                  {busy ? "Creating…" : "Create project"}
                </Button>
                <Button variant="ghost" disabled={busy} onClick={() => setAdding(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </FormField>
        {error && <StatusBanner className="text-sm">{error}</StatusBanner>}
      </form>
    </div>
  );
}

type ActionSection = "links" | "members" | "invites";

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
  const confirm = useConfirm();
  const [members, setMembers] = useState<TeamMember[] | null>(null);
  const [invites, setInvites] = useState<TeamInvite[]>([]);
  const [inviteLinks, setInviteLinks] = useState<TeamInviteLink[]>([]);
  const [linksError, setLinksError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionErrors, setActionErrors] = useState<Record<ActionSection, string | null>>({
    links: null,
    members: null,
    invites: null,
  });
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
    // On its own, so a failure here leaves the members on the page.
    if (admin) {
      api
        .listTeamInviteLinks(teamId)
        .then((next) => {
          if (cancelled) return;
          setInviteLinks(next);
          setLinksError(null);
        })
        .catch((e: Error) => {
          if (!cancelled && !isAuthRedirect(e)) setLinksError(e.message);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [teamId, admin, reload]);

  const myEmail = session?.user?.email?.toLowerCase();

  function setSectionError(section: ActionSection, message: string | null) {
    setActionErrors((prev) => ({ ...prev, [section]: message }));
  }

  async function run(section: ActionSection, key: string, action: () => Promise<unknown>) {
    setBusy(key);
    setSectionError(section, null);
    try {
      await action();
      setReload((n) => n + 1);
    } catch (err) {
      if (!isAuthRedirect(err)) setSectionError(section, (err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function revokeInviteLink(linkId: string) {
    setBusy(`revoke-link:${linkId}`);
    setSectionError("links", null);
    try {
      await api.revokeTeamInviteLink(teamId, linkId);
      setReload((n) => n + 1);
    } finally {
      setBusy(null);
    }
  }

  function leave(userId: string) {
    void confirm({
      title: `Leave ${team.name}?`,
      description: "You'll lose access to its projects.",
      confirmLabel: "Leave team",
      busyLabel: "Leaving…",
      tone: "destructive",
      onConfirm: async () => {
        setBusy(`remove:${userId}`);
        setSectionError("members", null);
        try {
          await api.removeMember(teamId, userId);
          localStorage.removeItem(LAST_PROJECT_KEY);
          // A full load, so the project list is fetched again without this Team.
          // Stays busy: the buttons of a Team they've left mustn't come back
          // while the page goes.
          window.location.assign("/");
        } catch (err) {
          setBusy(null);
          throw err;
        }
      },
    });
  }

  function removeMember(member: TeamMember) {
    void confirm({
      title: `Remove ${member.email}?`,
      description: `They'll lose access to ${team.name} and its projects. This also revokes every shareable invite link.`,
      confirmLabel: "Remove member",
      busyLabel: "Removing…",
      tone: "destructive",
      onConfirm: async () => {
        setSectionError("members", null);
        await api.removeMember(teamId, member.userId);
        setReload((n) => n + 1);
      },
    });
  }

  async function confirmRevokeInvite() {
    if (!pendingRevoke) return;
    const target = pendingRevoke;
    setBusy(`revoke:${target.id}`);
    setRevokeError(null);
    setSectionError("invites", null);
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
          hint={`Paste one or more addresses. They join when they sign in with the address you invite. ${ROLE_LABELS.member}: ${ROLE_HINTS.member.toLowerCase()}. ${ROLE_LABELS.admin}: ${ROLE_HINTS.admin.toLowerCase()}.`}
        >
          <InviteForm
            teamId={teamId}
            onInvited={() => {
              setSectionError("invites", null);
              setReload((n) => n + 1);
            }}
          />
        </SettingsSection>
      )}

      {admin && (
        <SettingsSection
          label="Shareable invite links"
          hint="Anyone signed in with an active link can join as a member. Revoke a link at any time. Removing someone from the team revokes every link."
        >
          <ShareableInviteLinks
            teamId={teamId}
            teamName={team.name}
            links={inviteLinks}
            loadError={linksError}
            actionError={actionErrors.links}
            busy={busy}
            onRetry={() => {
              setLinksError(null);
              setReload((n) => n + 1);
            }}
            onCreated={() => setReload((n) => n + 1)}
            onRevoke={revokeInviteLink}
            onActionError={(msg) => setSectionError("links", msg)}
          />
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
          actionError={actionErrors.members}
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
                  <span className="block truncate text-sm text-emphasis" title={m.name?.trim() || m.email}>
                    {m.name?.trim() || m.email}
                    {self && <span className="ml-1.5 text-xs text-muted">(you)</span>}
                  </span>
                  {m.name?.trim() && (
                    <span className="block truncate text-xs text-muted" title={m.email}>
                      {m.email}
                    </span>
                  )}
                </span>
                {roles.length > 0 ? (
                  <Select
                    value={m.role}
                    disabled={busy !== null}
                    aria-label={`Role for ${m.email}`}
                    align="end"
                    onValueChange={(v) => {
                      const next = roles.find((r) => r === v);
                      if (next)
                        void run("members", `role:${m.userId}`, () => api.setMemberRole(teamId, m.userId, next));
                    }}
                    className={selectClass}
                    options={roles.map((r: TeamRole) => ({ value: r, label: ROLE_LABELS[r] }))}
                  />
                ) : (
                  <Badge>{ROLE_LABELS[m.role]}</Badge>
                )}
                {self
                  ? !lastOwner && (
                      <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => leave(m.userId)}>
                        Leave
                      </Button>
                    )
                  : mayManage(actor, m.role) && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy !== null}
                        className="text-error hover:text-error"
                        onClick={() => removeMember(m)}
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
          <SettingsListCard actionError={actionErrors.invites}>
            {invites.map((invite) => {
              const expired = inviteExpired(invite.expiresAt);
              return (
                <li key={invite.id} className="flex flex-wrap items-center gap-2 px-4 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-emphasis" title={invite.email}>
                      {invite.email}
                    </span>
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
                      void run("invites", `resend:${invite.id}`, () =>
                        api.createInvite(teamId, invite.email, invite.role),
                      )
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
      <SettingsSection label="Projects" hint="Everyone in the team can open these.">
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
                  title={p.name}
                  className="block truncate text-sm text-emphasis underline underline-offset-4 focus-ring hover:text-default"
                >
                  {p.name}
                </Link>
                {p.allowedOrigins.length > 0 && (
                  <span className="block truncate text-xs text-muted" title={p.allowedOrigins.join(", ")}>
                    {p.allowedOrigins.join(", ")}
                  </span>
                )}
              </span>
            </li>
          ))}
        </SettingsListCard>
        {admin && <TeamProjectForm teamId={teamId} onCreated={onProjectCreated} />}
      </SettingsSection>

      <ConfirmDialog
        open={pendingRevoke !== null}
        title={pendingRevoke ? `Revoke invite for ${pendingRevoke.email}?` : ""}
        description={
          pendingRevoke ? `Their invite link will no longer work. You can send a new invite later if needed.` : ""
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
