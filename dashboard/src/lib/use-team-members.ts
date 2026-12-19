import type { TeamMember } from "@tellfix/shared";
import { useEffect, useMemo, useState } from "react";

import { api } from "./api";
import { useModules } from "./modules";

/** Display name for a team member: name when set, otherwise email. */
export function memberLabel(member: Pick<TeamMember, "name" | "email">): string {
  const name = member.name?.trim();
  return name || member.email;
}

/** One- or two-letter capital initials for a monochrome avatar badge. */
export function memberInitials(member: Pick<TeamMember, "name" | "email">): string {
  const label = memberLabel(member);
  const parts = label.split(/[\s@._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    const first = parts[0]?.[0] ?? "";
    const second = parts[1]?.[0] ?? "";
    return `${first}${second}`.toUpperCase();
  }
  return label.slice(0, 2).toUpperCase();
}

/** Handle used for @mentions: lowercase letters, numbers, and hyphens derived
 *  from the member's name (or email local-part). */
export function memberHandle(member: Pick<TeamMember, "name" | "email">): string {
  const base = member.name?.trim() || member.email.split("@")[0] || "member";
  return base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "member";
}

/** Extract team member userIds referenced via `@handle` in `body`. */
export function extractMentionIds(body: string, members: readonly TeamMember[]): string[] {
  const byHandle = new Map<string, string>();
  for (const m of members) {
    byHandle.set(memberHandle(m).toLowerCase(), m.userId);
  }
  const found = new Set<string>();
  const re = /(?:^|[\s(])@([a-z0-9][a-z0-9-]*)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(body)) !== null) {
    const handle = match[1]?.toLowerCase();
    const id = handle ? byHandle.get(handle) : undefined;
    if (id) found.add(id);
  }
  return [...found];
}

/** Fetches members for one or more teams (deduplicated) when the teams module
 *  is enabled. Returns a map of `teamId -> TeamMember[]` and a flat map of
 *  `userId -> TeamMember`. */
export function useTeamMembers(teamIds: readonly string[]): {
  byTeam: ReadonlyMap<string, TeamMember[]>;
  byUser: ReadonlyMap<string, TeamMember>;
  allMembers: TeamMember[];
} {
  const { has } = useModules();
  const enabled = has("teams");
  const key = useMemo(() => [...new Set(teamIds.filter(Boolean))].sort().join(","), [teamIds]);
  const [byTeam, setByTeam] = useState<ReadonlyMap<string, TeamMember[]>>(() => new Map());

  useEffect(() => {
    if (!enabled || !key) return;
    const ids = key.split(",");
    let cancelled = false;
    void Promise.all(
      ids.map(async (teamId): Promise<[string, TeamMember[]]> => {
        try {
          const members = await api.listMembers(teamId);
          return [teamId, members];
        } catch {
          return [teamId, []];
        }
      }),
    ).then((entries) => {
      if (!cancelled) setByTeam(new Map(entries));
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, key]);

  const effectiveByTeam = useMemo(() => (enabled && key ? byTeam : new Map<string, TeamMember[]>()), [enabled, key, byTeam]);

  const { byUser, allMembers } = useMemo(() => {
    const map = new Map<string, TeamMember>();
    for (const members of effectiveByTeam.values()) {
      for (const m of members) {
        if (!map.has(m.userId)) map.set(m.userId, m);
      }
    }
    const sorted = [...map.values()].sort((a, b) => memberLabel(a).localeCompare(memberLabel(b)));
    return { byUser: map, allMembers: sorted };
  }, [effectiveByTeam]);

  return { byTeam: effectiveByTeam, byUser, allMembers };
}
