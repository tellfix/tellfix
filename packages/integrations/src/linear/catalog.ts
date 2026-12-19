import type {
  LinearLabel,
  LinearRef,
  LinearStateType,
  LinearTeam,
  LinearTeamSummary,
  LinearWorkflowState,
} from "@tellfix/shared";

import type { FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";
import { LinearApiError, linearGraphql, nodes, str } from "./client.ts";

export interface LinearCatalogOptions {
  /** An OAuth access token. */
  token: string;
  apiUrl?: string;
  fetch?: FetchLike;
}

/** The workspace a token reaches: what a connection is named after. */
export interface LinearOrganization {
  id: string;
  name: string;
  urlKey: string;
}

/** What one workspace offers the destination pickers. Every call throws
 *  `LinearApiError`. */
export interface LinearCatalog {
  organization(): Promise<LinearOrganization>;
  /** Every team the token can see, by name. */
  teams(): Promise<LinearTeamSummary[]>;
  /** One team with its workflow states, the labels an issue in it can have
   *  (its own and the workspace's) and its projects that aren't finished.
   *  A 404 when the token can't see it. */
  team(id: string): Promise<LinearTeam>;
}

const TEAMS = `query Teams($after: String) {
  teams(first: 100, after: $after) { nodes { id name key } pageInfo { hasNextPage endCursor } }
}`;

const TEAM = `query Team($id: String!) {
  team(id: $id) {
    id name key
    states(first: 100) { nodes { id name type position } }
    labels(first: 250) { nodes { id name isGroup team { id } } }
    projects(first: 100) { nodes { id name completedAt canceledAt } }
  }
}`;

/** Teams a workspace can have before the picker stops listing them. */
const TEAM_PAGES = 10;

export function linear(options: LinearCatalogOptions): LinearCatalog {
  const call = (query: string, variables?: Record<string, unknown>) =>
    linearGraphql({ query, variables, token: options.token, apiUrl: options.apiUrl, fetch: options.fetch });

  return {
    async organization() {
      const data = await call("query { organization { id name urlKey } }");
      const org = isRecord(data.organization) ? data.organization : {};
      const id = str(org.id);
      if (!id) throw new LinearApiError(502, "Linear returned no workspace");
      return { id, name: str(org.name) ?? id, urlKey: str(org.urlKey) ?? "" };
    },
    async teams() {
      const out: LinearTeamSummary[] = [];
      let after: string | undefined;
      for (let page = 0; page < TEAM_PAGES; page++) {
        const data = await call(TEAMS, after ? { after } : {});
        for (const t of nodes(data.teams)) {
          const team = summary(t);
          if (team) out.push(team);
        }
        const info = isRecord(data.teams) && isRecord(data.teams.pageInfo) ? data.teams.pageInfo : {};
        after = info.hasNextPage === true ? str(info.endCursor) : undefined;
        if (!after) break;
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    },
    async team(id) {
      const data = await call(TEAM, { id });
      const team = isRecord(data.team) ? summary(data.team) : undefined;
      if (!team || !isRecord(data.team)) throw new LinearApiError(404, "Linear has no such team");
      // A team's labels include the workspace's (those have no team), so
      // they are listed once, from here.
      const labels = applicable(nodes(data.team.labels)).sort((a, b) => a.name.localeCompare(b.name));
      const projects: LinearRef[] = nodes(data.team.projects)
        .filter((p) => !p.completedAt && !p.canceledAt)
        .flatMap((p) => ref(p) ?? [])
        .sort((a, b) => a.name.localeCompare(b.name));
      return { ...team, states: workflowStates(data.team.states), labels, projects };
    },
  };
}

/** The order Linear shows a team's states in: by category, then position. */
const STATE_ORDER: Record<LinearStateType, number> = {
  triage: 0,
  backlog: 1,
  unstarted: 2,
  started: 3,
  completed: 4,
  canceled: 5,
};

export function isStateType(v: unknown): v is LinearStateType {
  return typeof v === "string" && v in STATE_ORDER;
}

/** A `states` connection as the states a team has, in the order Linear shows them. */
export function workflowStates(connection: unknown): LinearWorkflowState[] {
  return nodes(connection)
    .flatMap((s) => {
      const named = ref(s);
      return named && isStateType(s.type)
        ? [{ ...named, type: s.type, position: typeof s.position === "number" ? s.position : 0 }]
        : [];
    })
    .sort((a, b) => STATE_ORDER[a.type] - STATE_ORDER[b.type] || a.position - b.position)
    .map(({ position: _, ...state }) => state);
}

function summary(v: Record<string, unknown>): LinearTeamSummary | undefined {
  const named = ref(v);
  return named && { ...named, key: str(v.key) ?? "" };
}

function ref(v: Record<string, unknown>): LinearRef | undefined {
  const id = str(v.id);
  return id ? { id, name: str(v.name) ?? id } : undefined;
}

/** Labels an issue can be given (a group label only holds others), each
 *  with its team, or none for a workspace label. */
function applicable(list: Record<string, unknown>[]): LinearLabel[] {
  return list
    .filter((l) => l.isGroup !== true)
    .flatMap((l) => {
      const named = ref(l);
      if (!named) return [];
      const teamId = isRecord(l.team) ? str(l.team.id) : undefined;
      return [teamId ? { ...named, teamId } : named];
    });
}
