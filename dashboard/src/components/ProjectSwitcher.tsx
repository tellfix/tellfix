import { useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
import type { Project, Team } from "@tellfix/shared";

import { FormField } from "./ui/form-field";
import { Select } from "./ui/select";
import { track } from "../lib/analytics";
import { api, isAuthRedirect } from "../lib/api";
import { StatusBanner } from "./ui/status-banner";
import {
  adminTeams,
  createProjectError,
  emptyTeams,
  groupByTeam,
  newProjectTeam,
  OWN_TEAM_HINT,
  PROJECT_NAME_MAX,
} from "../lib/team";
import { cn, LOCALHOST_ORIGIN, normalizeOrigin } from "../lib/utils";

export function ProjectSwitcher({
  current,
  projects,
  teams = [],
  onCreated,
}: {
  /** null = the all-projects view. */
  current: Project | null;
  projects: Project[];
  teams?: Team[];
  onCreated: (project: Project) => void;
}) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [domain, setDomain] = useState("");
  const [allowLocalhost, setAllowLocalhost] = useState(false);
  const [selectedTeamId, setSelectedTeamId] = useState("");
  const [busy, setBusy] = useState(false);
  const [domainError, setDomainError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const listboxId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const navigate = useNavigate();
  const groups = groupByTeam(projects);
  const withoutProjects = emptyTeams(projects, teams);
  // Teams are named only once there is more than one to tell apart.
  const nameTeams = groups.length + withoutProjects.length > 1;
  const manageableTeams = adminTeams(projects, teams);
  const defaultTeamId = newProjectTeam(current, projects, teams) ?? manageableTeams[0]?.id ?? "";
  const effectiveTeamId = manageableTeams.some((t) => t.id === selectedTeamId) ? selectedTeamId : defaultTeamId;
  const singleTeam = manageableTeams.length === 1 ? manageableTeams[0] : undefined;

  const optionIds = [
    ...(projects.length > 1 ? ["all"] : []),
    ...groups.flatMap(({ projects: inTeam }) => inTeam.map((p) => p.id)),
  ];
  const selectedIndex = Math.max(0, optionIds.indexOf(current ? current.id : "all"));

  function openMenu() {
    setActiveIndex(selectedIndex);
    setOpen(true);
  }

  function startCreating() {
    setSelectedTeamId(defaultTeamId);
    setCreating(true);
  }

  function close(restoreFocus = true) {
    setOpen(false);
    setCreating(false);
    setName("");
    setDomain("");
    setAllowLocalhost(false);
    setSelectedTeamId("");
    setDomainError(null);
    setError(null);
    if (restoreFocus) triggerRef.current?.focus();
  }

  function focusOption(index: number) {
    const options = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []);
    if (options.length === 0) return;
    const clamped = ((index % options.length) + options.length) % options.length;
    setActiveIndex(clamped);
    options[clamped]?.focus();
  }

  function handleListKeyDown(e: React.KeyboardEvent) {
    if (creating) return;
    const options = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []);
    if (options.length === 0) return;
    const focused = options.indexOf(document.activeElement as HTMLButtonElement);
    const currentIdx = focused >= 0 ? focused : activeIndex;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      focusOption(focused < 0 ? 0 : currentIdx + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusOption(focused < 0 ? options.length - 1 : currentIdx - 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      focusOption(0);
    } else if (e.key === "End") {
      e.preventDefault();
      focusOption(options.length - 1);
    }
  }

  useEffect(() => {
    if (!open || creating) return;
    const options = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []);
    options[selectedIndex]?.focus();
  }, [open, creating, selectedIndex]);

  useEffect(() => {
    // Not while a create is out: closing would wipe the form, and its error
    // would only turn up on the next open.
    if (!open || busy) return;
    const onDown = (e: PointerEvent) => {
      // The Team menu is up: this press closes that, wherever it lands.
      if (document.querySelector("[data-radix-select-viewport]")) return;
      if (ref.current && e.target instanceof Node && !ref.current.contains(e.target)) close(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (e.defaultPrevented || document.querySelector("[data-radix-select-viewport]")) return;
        e.preventDefault();
        close();
      }
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, busy]);

  async function create(e: React.SubmitEvent) {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setError(null);
    const origin = domain.trim() ? normalizeOrigin(domain) : null;
    if (domain.trim() && !origin) {
      setDomainError("Enter a domain like myapp.com or *.myapp.com");
      return;
    }
    setBusy(true);
    try {
      const allowedOrigins = origin
        ? allowLocalhost && origin !== LOCALHOST_ORIGIN
          ? [origin, LOCALHOST_ORIGIN]
          : [origin]
        : undefined;
      const teamId = effectiveTeamId || undefined;
      const project = await api.createProject({
        name: name.trim(),
        ...(allowedOrigins ? { allowedOrigins } : {}),
        ...(teamId ? { teamId } : {}),
      });
      track("project_created", { first: false });
      onCreated(project);
      close();
      navigate(`/projects/${project.id}`);
    } catch (err) {
      if (!isAuthRedirect(err)) setError(createProjectError(err));
    } finally {
      setBusy(false);
    }
  }

  let optionCursor = 0;

  return (
    <div ref={ref} className="relative min-w-0">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        onClick={() => {
          if (busy) return;
          if (open) close();
          else openMenu();
        }}
        onKeyDown={(e) => {
          if (busy) return;
          if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            openMenu();
          } else if (open) {
            handleListKeyDown(e);
          }
        }}
        className="flex w-full min-w-0 items-center gap-2 rounded-lg border border-interactive px-2.5 py-2 text-left text-sm text-emphasis focus-ring hover:bg-interactive-hover"
      >
        <span className="min-w-0 flex-1 truncate" title={current?.name ?? "All projects"}>
          {current?.name ?? "All projects"}
        </span>
        <span className="sr-only">, switch project</span>
        <ChevronsUpDown aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted" />
      </button>

      {open && (
        // Under the trigger above it, a raised surface like the other menus.
        <div className="absolute left-0 right-0 top-full z-20 mt-1 min-w-56 overflow-hidden rounded-xl bg-elevated shadow-3xl">
          {/* a long list scrolls itself, not the page behind it */}
          <div className="max-h-64 overflow-y-auto overscroll-contain py-1">
            <ul ref={listRef} id={listboxId} role="listbox" aria-label="Projects" onKeyDown={handleListKeyDown}>
              {projects.length > 1 &&
                (() => {
                  const idx = optionCursor++;
                  return (
                    <li role="none" className="pb-2">
                      <button
                        type="button"
                        role="option"
                        aria-selected={current === null}
                        tabIndex={activeIndex === idx ? 0 : -1}
                        onFocus={() => setActiveIndex(idx)}
                        onClick={() => {
                          close();
                          if (current !== null) navigate("/projects/all");
                        }}
                        className={cn(
                          "flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm focus-ring hover:bg-interactive-hover focus-ring-inset",
                          current === null ? "text-emphasis" : "text-default",
                        )}
                      >
                        <span className="min-w-0 flex-1 truncate" title="All projects">
                          All projects
                        </span>
                        {current === null && <Check aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted" />}
                      </button>
                    </li>
                  );
                })()}
              {groups.map(({ team, projects: inTeam }) => (
                <li key={team.id} role="presentation">
                  {nameTeams && (
                    <p className="truncate px-3 pb-1 pt-2 text-xs text-muted" title={team.name}>
                      {team.name}
                    </p>
                  )}
                  <ul role="group" aria-label={team.name}>
                    {inTeam.map((p) => {
                      const idx = optionCursor++;
                      return (
                        <li key={p.id} role="none">
                          <button
                            type="button"
                            role="option"
                            aria-selected={p.id === current?.id}
                            tabIndex={activeIndex === idx ? 0 : -1}
                            onFocus={() => setActiveIndex(idx)}
                            onClick={() => {
                              close();
                              if (p.id !== current?.id) navigate(`/projects/${p.id}`);
                            }}
                            className={cn(
                              "flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm focus-ring hover:bg-interactive-hover focus-ring-inset",
                              p.id === current?.id ? "text-emphasis" : "text-default",
                            )}
                          >
                            <span className="min-w-0 flex-1 truncate" title={p.name}>
                              {p.name}
                            </span>
                            {p.id === current?.id && <Check aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted" />}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))}
            </ul>
            {/* Outside the listbox, which may only hold options. */}
            {withoutProjects.map((team) => (
              <div key={team.id}>
                {nameTeams && (
                  <p className="truncate px-3 pb-1 pt-2 text-xs text-muted" title={team.name}>
                    {team.name}
                  </p>
                )}
                <p className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs text-muted">
                  No projects yet
                  <Link
                    to={`/teams/${team.id}`}
                    aria-label={`Team settings for ${team.name}`}
                    onClick={() => close(false)}
                    className="shrink-0 text-emphasis underline underline-offset-2 focus-ring hover:text-default"
                  >
                    Team settings
                  </Link>
                </p>
              </div>
            ))}
          </div>
          <div className="pt-1">
            {creating ? (
              <form onSubmit={create} className="space-y-2.5 p-2.5">
                <p className="text-xs font-bold text-emphasis">New project</p>
                {manageableTeams.length > 1 ? (
                  <FormField label="Team" className="space-y-1" labelClassName="block text-xs text-muted">
                    {(control) => (
                      <Select
                        {...control}
                        value={effectiveTeamId}
                        onValueChange={setSelectedTeamId}
                        disabled={busy}
                        className="h-8 w-full min-w-0 rounded-md border border-interactive bg-transparent px-2.5 text-sm text-emphasis"
                        options={manageableTeams.map((t) => ({ value: t.id, label: t.name }))}
                      />
                    )}
                  </FormField>
                ) : !singleTeam ? (
                  <p className="text-xs text-muted">{OWN_TEAM_HINT}</p>
                ) : (
                  nameTeams && (
                    <p className="truncate text-xs text-muted" title={`Team: ${singleTeam.name}`}>
                      Team: <span className="text-emphasis">{singleTeam.name}</span>
                    </p>
                  )
                )}
                <FormField label="Project name" className="space-y-1" labelClassName="block text-xs text-muted">
                  {(control) => (
                    <input
                      {...control}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Project name"
                      maxLength={PROJECT_NAME_MAX}
                      autoFocus
                      disabled={busy}
                      className="h-8 w-full min-w-0 rounded-md border border-interactive bg-transparent px-2.5 text-sm text-emphasis placeholder:text-muted focus-ring aria-invalid:border-error"
                    />
                  )}
                </FormField>
                <FormField
                  label="Domain (optional) - e.g. myapp.com or *.myapp.com"
                  className="space-y-1"
                  labelClassName="block text-xs text-muted"
                  error={domainError}
                  errorClassName="mt-2.5 px-0.5 text-xs text-error"
                >
                  {(control) => (
                    <div className="space-y-2.5">
                      <input
                        {...control}
                        value={domain}
                        onChange={(e) => {
                          setDomain(e.target.value);
                          setDomainError(null);
                        }}
                        placeholder="myapp.com or *.myapp.com"
                        disabled={busy}
                        className="h-8 w-full min-w-0 rounded-md border border-interactive bg-transparent px-2.5 text-sm text-emphasis placeholder:text-muted focus-ring aria-invalid:border-error"
                      />
                      {domain.trim() && (
                        <label className="flex cursor-pointer items-center gap-2 text-xs text-default select-none">
                          <input
                            type="checkbox"
                            checked={allowLocalhost}
                            onChange={(e) => setAllowLocalhost(e.target.checked)}
                            disabled={busy}
                            className="size-3.5 accent-[var(--bg-brand)]"
                          />
                          Also allow localhost for local testing
                        </label>
                      )}
                      <button
                        type="submit"
                        disabled={busy || !name.trim()}
                        className="h-8 w-full rounded-md bg-brand text-sm text-on-brand focus-ring enabled:hover:bg-brand-hover disabled:pointer-events-none disabled:inset-ring disabled:inset-ring-(--border-default) disabled:bg-elevated disabled:text-muted"
                      >
                        {busy ? "Creating…" : "Create project"}
                      </button>
                    </div>
                  )}
                </FormField>
                {error && <StatusBanner className="mt-2.5 px-0.5 text-xs">{error}</StatusBanner>}
              </form>
            ) : (
              <button
                type="button"
                onClick={startCreating}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-muted focus-ring hover:bg-interactive-hover hover:text-emphasis focus-ring-inset"
              >
                <Plus aria-hidden className="h-3.5 w-3.5" /> New project
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
