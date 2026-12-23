import { createHmac } from "node:crypto";
import { vi } from "vitest";

import { app } from "../src/app.ts";
import { testEnv } from "./env.ts";

export interface LinearCall {
  /** `oauth/token`, or the GraphQL operation's name (`Create`, `Team`...). */
  op: string;
  authorization: string;
  body: Record<string, unknown>;
}

/** The workspace the fake's app was approved for. */
export const LINEAR_ORG = { id: "org-acme", name: "Acme", urlKey: "acme" };
/** What "good-code" is exchanged for. Nothing else is accepted, unless a
 *  refresh gave out another. */
export const LINEAR_TOKEN = "lin_oauth_fake";
export const LINEAR_REFRESH = "lin_refresh_fake";

export const WEB_TEAM = { id: "team-web", name: "Web", key: "WEB" };
const STATES = [
  { id: "st-triage", name: "Triage", type: "triage", position: 0 },
  { id: "st-backlog", name: "Backlog", type: "backlog", position: 0 },
  { id: "st-todo", name: "Todo", type: "unstarted", position: 0 },
  { id: "st-doing", name: "In Progress", type: "started", position: 0 },
  { id: "st-done", name: "Done", type: "completed", position: 0 },
  { id: "st-canceled", name: "Canceled", type: "canceled", position: 0 },
  { id: "st-dup", name: "Duplicate", type: "canceled", position: 1 },
];

interface FakeIssue {
  id: string;
  identifier: string;
  stateId: string;
  input: Record<string, unknown>;
}

/**
 * Stubs global fetch with the slice of Linear the backend calls: OAuth's
 * token endpoint and GraphQL, for the workspace Acme with one team, Web.
 * Requests to any other host go to the real fetch. Returns the recorded
 * calls and the issues it holds.
 */
export function fakeLinear(
  opts: {
    /** Every GraphQL call is refused as unauthenticated: access was revoked. */
    rejectAll?: boolean;
    /** Every refresh is refused (`invalid_grant`). */
    rejectRefresh?: boolean;
    /** What `oauth/token` answers instead, merged over a working answer. */
    tokens?: Record<string, unknown>;
    /** Refuses creating issues with this Linear error message. */
    refuseCreate?: string;
  } = {},
) {
  const calls: LinearCall[] = [];
  const issues = new Map<string, FakeIssue>();
  const valid = new Set([LINEAR_TOKEN]);
  let made = 0;

  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "api.linear.app") return realFetch(input, init);
    const headers = new Headers(init?.headers);
    const raw = typeof init?.body === "string" ? init.body : "";
    const authorization = headers.get("authorization") ?? "";
    if (url.pathname === "/oauth/token") {
      const body = Object.fromEntries(new URLSearchParams(raw));
      calls.push({ op: "oauth/token", authorization, body });
      return json(...token(body, authorization));
    }
    const body = JSON.parse(raw) as { query: string; variables?: Record<string, unknown> };
    const op =
      /^\s*(?:query|mutation)\s+(\w+)/.exec(body.query)?.[1] ??
      (body.query.includes("organization") ? "Organization" : "?");
    calls.push({ op, authorization, body: body.variables ?? {} });
    if (opts.rejectAll || !valid.has(authorization.replace(/^Bearer /, ""))) {
      return json(400, {
        errors: [{ message: "Authentication required", extensions: { code: "AUTHENTICATION_ERROR" } }],
      });
    }
    return json(200, graphql(op, body.variables ?? {}));
  });

  function token(form: Record<string, string>, authorization: string): [number, unknown] {
    if (authorization !== `Basic ${btoa(`${testEnv.LINEAR_CLIENT_ID}:${testEnv.LINEAR_CLIENT_SECRET}`)}`) {
      return [401, { error: "invalid_client" }];
    }
    if (form.grant_type === "authorization_code" && form.code === "good-code") {
      return [
        200,
        {
          access_token: LINEAR_TOKEN,
          token_type: "Bearer",
          expires_in: 86399,
          scope: "read issues:create comments:create",
          refresh_token: LINEAR_REFRESH,
          ...opts.tokens,
        },
      ];
    }
    if (form.grant_type === "refresh_token" && !opts.rejectRefresh) {
      const n = calls.filter((c) => c.op === "oauth/token").length;
      const access = `lin_oauth_refreshed_${n}`;
      valid.add(access);
      return [
        200,
        {
          access_token: access,
          token_type: "Bearer",
          expires_in: 86399,
          scope: "read issues:create comments:create",
          refresh_token: `lin_refresh_${n}`,
        },
      ];
    }
    return [400, { error: "invalid_grant", error_description: "The refresh token is invalid" }];
  }

  function graphql(op: string, vars: Record<string, unknown>): unknown {
    const nodes = (list: unknown[]) => ({ nodes: list });
    switch (op) {
      case "Organization":
        return { data: { organization: LINEAR_ORG } };
      case "Teams":
        return { data: { teams: { ...nodes([WEB_TEAM]), pageInfo: { hasNextPage: false, endCursor: null } } } };
      case "Team":
        if (vars.id !== WEB_TEAM.id) return { data: null, errors: [{ message: "Entity not found: Team" }] };
        return {
          data: {
            team: {
              ...WEB_TEAM,
              states: nodes(STATES),
              // The team's labels and the workspace's (no team), as Linear lists them.
              labels: nodes([
                { id: "lab-bug", name: "Bug", isGroup: false, team: { id: WEB_TEAM.id } },
                { id: "lab-feature", name: "Feature", isGroup: false, team: null },
              ]),
              projects: nodes([{ id: "proj-launch", name: "Launch", completedAt: null, canceledAt: null }]),
            },
          },
        };
      case "Create": {
        if (opts.refuseCreate)
          return { data: null, errors: [{ message: opts.refuseCreate, extensions: { code: "INVALID_INPUT" } }] };
        const input = vars.input as Record<string, unknown>;
        made++;
        const issue = {
          id: `issue-${made}`,
          identifier: `WEB-${made}`,
          stateId: (input.stateId as string) ?? "st-triage",
          input,
        };
        issues.set(issue.id, issue);
        return {
          data: {
            issueCreate: { success: true, issue: { id: issue.id, identifier: issue.identifier, url: urlOf(issue) } },
          },
        };
      }
      case "Issue": {
        const issue = issues.get(vars.id as string);
        if (!issue) return { data: null, errors: [{ message: "Entity not found: Issue" }] };
        const state = STATES.find((s) => s.id === issue.stateId)!;
        return {
          data: {
            issue: {
              id: issue.id,
              identifier: issue.identifier,
              url: urlOf(issue),
              state: { id: state.id, name: state.name, type: state.type },
              team: { id: WEB_TEAM.id, states: nodes(STATES) },
            },
          },
        };
      }
      case "Move": {
        const issue = issues.get(vars.id as string);
        if (!issue) return { data: null, errors: [{ message: "Entity not found: Issue" }] };
        issue.stateId = vars.stateId as string;
        return { data: { issueUpdate: { success: true } } };
      }
      default:
        throw new Error(`fakeLinear: no answer for ${op}`);
    }
  }

  return {
    calls,
    issues,
    /** The state a Linear issue is in now. */
    stateOf: (id: string) => issues.get(id)?.stateId,
    /** Moves an issue in Linear, as someone working there would. */
    move: (id: string, stateId: string) => {
      issues.get(id)!.stateId = stateId;
    },
    moves: () => calls.filter((c) => c.op === "Move").map((c) => c.body.stateId),
  };
}

function urlOf(issue: FakeIssue): string {
  return `https://linear.app/${LINEAR_ORG.urlKey}/issue/${issue.identifier}/some-title`;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** Posts a webhook as Linear signs it. */
export function sendLinearEvent(
  payload: Record<string, unknown>,
  opts: { secret?: string; timestamp?: number; delivery?: string; to?: Pick<typeof app, "request"> } = {},
) {
  const raw = JSON.stringify({
    organizationId: LINEAR_ORG.id,
    webhookTimestamp: opts.timestamp ?? Date.now(),
    ...payload,
  });
  const signature = createHmac("sha256", opts.secret ?? testEnv.LINEAR_WEBHOOK_SECRET!)
    .update(raw)
    .digest("hex");
  return (opts.to ?? app).request("/webhooks/linear", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "linear-signature": signature,
      "linear-delivery": opts.delivery ?? crypto.randomUUID(),
      "linear-event": String(payload.type ?? ""),
    },
    body: raw,
  });
}
