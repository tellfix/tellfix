import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Deps } from "../deps.ts";
import type { SealedCredentials } from "../store/credentials.ts";
import { asanaSync } from "./asana-sync.ts";
import { azureDevopsSync } from "./azure-devops-sync.ts";
import { basecampSync } from "./basecamp-sync.ts";
import { clickupSync } from "./clickup-sync.ts";
import { gitlabSync } from "./gitlab-sync.ts";
import { intercomSync } from "./intercom-sync.ts";
import { jiraSync } from "./jira-sync.ts";
import { mondaySync } from "./monday-sync.ts";
import { notionSync } from "./notion-sync.ts";
import { sealStoredTokens } from "./oauth-tokens.ts";
import { shortcutSync } from "./shortcut-sync.ts";
import type { StatusSync, SyncTarget } from "./status-sync.ts";
import { teamworkSync } from "./teamwork-sync.ts";
import { trelloSync } from "./trello-sync.ts";
import { wrikeSync } from "./wrike-sync.ts";
import { zendeskSync } from "./zendesk-sync.ts";

// What each tool's read() does with a failed answer. Dropping an event the
// tool would have sent again loses a status change; asking again for an item
// that is gone gets the webhook turned off. Each tool has its own rule, so
// each has its own row. The tools' real clients run, against a stubbed fetch.

const KEY = Buffer.alloc(32, 9).toString("base64");
const SETTINGS = { clientId: "id", clientSecret: "secret", signingSecret: "signing", encryptionKey: KEY };
const STATUSES = [400, 401, 403, 404, 429, 500];
const PAGE = "0123456789abcdef0123456789abcdef";

interface Rule {
  sync: StatusSync;
  /** The statuses read() answers null to; it throws on the rest, to be sent again. */
  dropped: number[];
  /** Its access token expires, so the one refused is the refreshed one. */
  refreshes?: true;
  /** A 401 while syncing leaves the connection as it is. */
  neverMarks?: true;
  item: { externalId?: string; externalUrl?: string };
  config?: object;
}

const RULES: Rule[] = [
  {
    sync: asanaSync,
    dropped: [400, 401, 403, 404],
    refreshes: true,
    item: { externalUrl: "https://app.asana.com/0/1/task/12" },
  },
  {
    sync: azureDevopsSync,
    dropped: [401, 403, 404],
    item: { externalId: "12" },
    config: { organization: "acme", project: { id: "p1" } },
  },
  {
    sync: basecampSync,
    dropped: [400, 401, 403, 404],
    refreshes: true,
    item: { externalId: "12" },
    config: { account: { id: "1" } },
  },
  { sync: clickupSync, dropped: [401, 404], item: { externalUrl: "https://app.clickup.com/t/a1" } },
  {
    sync: gitlabSync,
    dropped: [401, 404],
    refreshes: true,
    neverMarks: true,
    item: { externalId: "gitlab.com:1:2" },
  },
  {
    sync: intercomSync,
    dropped: [401, 404],
    item: { externalUrl: "https://app.intercom.com/a/inbox/acme/inbox/conversation/9" },
  },
  {
    sync: jiraSync,
    dropped: [401, 403, 404],
    refreshes: true,
    item: { externalUrl: "https://acme.atlassian.net/browse/WEB-1" },
  },
  {
    sync: mondaySync,
    dropped: [400, 401, 403, 404],
    refreshes: true,
    item: { externalId: "12" },
    config: { board: { id: "1" }, status: { column: { id: "status" }, done: { id: 1 } } },
  },
  {
    sync: notionSync,
    dropped: [400, 401, 403, 404],
    refreshes: true,
    item: { externalId: PAGE },
    config: { status: { property: { id: "st" } } },
  },
  { sync: shortcutSync, dropped: [401, 404], item: { externalUrl: "https://app.shortcut.com/acme/story/12" } },
  { sync: teamworkSync, dropped: [400, 401, 403, 404], item: { externalId: "12" } },
  {
    sync: trelloSync,
    dropped: [401, 404],
    refreshes: true,
    item: { externalUrl: "https://trello.com/c/abc" },
    config: { board: { id: "b" }, list: { id: "todo" }, doneList: { id: "done" } },
  },
  {
    sync: wrikeSync,
    dropped: [400, 401, 403, 404],
    refreshes: true,
    item: { externalId: "IEAAAAAQKQAAAAAB" },
    config: { space: { id: "s" } },
  },
  { sync: zendeskSync, dropped: [401, 404], item: { externalUrl: "https://acme.zendesk.com/agent/tickets/12" } },
];

/** What a connection stores, with the fields every tool here looks for. A
 *  tool that keeps a bare token takes the whole of it as one. */
const STORED = {
  accessToken: "old",
  refreshToken: "r1",
  expiresAt: 0,
  baseUrl: "https://gitlab.com",
  apiBase: "https://acme.teamwork.com",
  token: "old",
  slug: "acme",
  webhookSecret: "hook",
};

/** Reads the rule's item with the tool answering `status`, or refusing to
 *  refresh the token when it is "refused". */
async function read({ sync, item, config = {} }: Rule, status: number | "refused", stored = STORED) {
  const base = { id: crypto.randomUUID(), teamId: "team", provider: sync.provider, externalId: "acme" };
  const original = await sealStoredTokens(KEY, base, stored);
  const connection = { ...base, status: "active", credentials: original };
  const saved: SealedCredentials[] = [];
  const marked: unknown[] = [];
  const integrations = {
    getConnection: async () => connection,
    listConnections: async () => [],
    replaceCredentials: async (_id: string, _from: SealedCredentials, to: SealedCredentials) => saved.push(to) > 0,
    setConnectionStatus: async (_id: string, to: string, expected: { credentials: SealedCredentials }) =>
      marked.push([to, expected.credentials]) > 0,
  };
  vi.stubGlobal("fetch", async (url: string | URL) => {
    if (!String(url).endsWith("token")) return Response.json({}, { status: Number(status) });
    if (status === "refused") return Response.json({ error: "invalid_grant" }, { status: 400 });
    return Response.json({ access_token: "new", refresh_token: "r2", expires_in: 7200, token_type: "bearer" });
  });
  // Some tools wait before trying a 429 or a refused refresh again: don't.
  vi.stubGlobal("setTimeout", (done: () => void) => queueMicrotask(done));
  const deps = {
    store: { integrations },
    options: { publicUrl: "https://tellfix.test" },
    integrations: { [sync === azureDevopsSync ? "azureDevops" : sync.provider]: SETTINGS },
  } as unknown as Deps;
  const target = { connection, destination: { provider: sync.provider, config } } as unknown as SyncTarget;
  const result = sync.read(deps, target, { externalId: null, externalUrl: null, ...item });
  const outcome = await result.catch((err: unknown) => err);
  return { outcome, original, saved, marked };
}

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(RULES.map((rule) => ({ name: rule.sync.provider, rule })))("$name read()", ({ rule }) => {
  it.each(STATUSES)("on a %i", async (status) => {
    const { outcome, original, saved, marked } = await read(rule, status);
    if (rule.dropped.includes(status)) expect(outcome).toBeNull();
    else expect(String(outcome)).toMatch(/could not read|AzureDevopsApiError|GitlabApiError/);
    expect(saved).toHaveLength(rule.refreshes ? 1 : 0);
    // Only the credentials Tellfix called with, so a reconnect since is left alone.
    const used = saved[0] ?? original;
    expect(marked).toEqual(status === 401 && !rule.neverMarks ? [["needs_reauth", used]] : []);
  });
});

describe("a grant the tool no longer takes", () => {
  it.each(
    RULES.filter((rule) => rule.refreshes && !rule.neverMarks).map((rule) => ({ name: rule.sync.provider, rule })),
  )("marks the $name connection when the refresh is refused", async ({ rule }) => {
    const { outcome, original, marked } = await read(rule, "refused");
    expect(outcome).toBeNull();
    expect(marked).toEqual([["needs_reauth", original]]);
  });

  it("marks a Teamwork connection for a site this server doesn't use", async () => {
    const rule = { sync: teamworkSync, dropped: [], item: { externalId: "12" } };
    const { outcome, original, marked } = await read(rule, 500, { ...STORED, apiBase: "https://example.com" });
    expect(outcome).toBeNull();
    expect(marked).toEqual([["needs_reauth", original]]);
  });
});

it("logs why a Notion page can't be read, as its mapping may need fixing", async () => {
  const rule = RULES.find((r) => r.sync === notionSync);
  if (!rule) throw new Error("no Notion rule");
  await read(rule, 400);
  expect(logged).toHaveBeenCalledWith(
    expect.stringMatching(/^\[integrations\] could not read Notion page .+'s status/),
  );
});
