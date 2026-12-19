import type { JiraDestinationConfig } from "@tellfix/shared";
import { vi } from "vitest";

import { createFakeJira, type FakeJira, type FakeJiraOptions } from "../scripts/fake-jira.ts";
import { sealJira, type StoredJira } from "../src/integrations/jira.ts";
import { getStore } from "../src/store/index.ts";
import { testEnv } from "./env.ts";
import { teamOf } from "./helpers.ts";

/** The two sites the fake grant reaches. */
export const ACME = { id: "cloud-acme", name: "Acme", url: "https://acme.atlassian.net" };
export const BETA = { id: "cloud-beta", name: "Beta", url: "https://beta.atlassian.net" };

/**
 * Stubs global fetch with the fake Jira (scripts/fake-jira.ts) for
 * Atlassian's sign-in and API hosts and the sites' own. Requests to any other
 * host go to the real fetch. Returns the fake, to look into and steer.
 */
export function fakeJira(opts: FakeJiraOptions = {}): FakeJira {
  const fake = createFakeJira({
    clientId: testEnv.JIRA_CLIENT_ID,
    clientSecret: testEnv.JIRA_CLIENT_SECRET,
    sites: [ACME, BETA],
    ...opts,
  });
  const hosts = new Set(["auth.atlassian.com", "api.atlassian.com", ...fake.sites.map((s) => new URL(s.url).host)]);
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    if (!hosts.has(new URL(request.url).host)) return realFetch(input, init);
    return fake.handle(request);
  });
  return fake;
}

/** A Jira connection for the Team `userId` owns, holding tokens the fake
 *  gave out (so they work), for `site`. */
export async function makeJiraConnection(
  userId: string,
  fake: FakeJira,
  over: { site?: typeof ACME; stored?: Partial<StoredJira> } = {},
) {
  const site = over.site ?? ACME;
  const code = fake.issueCode("x");
  const res = await fake.handle(
    new Request("https://auth.atlassian.com/oauth/token", {
      method: "POST",
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        redirect_uri: "x",
        client_id: fake.clientId,
        client_secret: fake.clientSecret,
      }),
    }),
  );
  const tokens = (await res.json()) as { access_token: string; refresh_token: string; expires_in: number };
  const identity = { teamId: await teamOf(userId), provider: "jira" as const, externalId: site.id };
  const stored: StoredJira = {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: Date.now() + tokens.expires_in * 1000,
    siteUrl: site.url,
    ...over.stored,
  };
  return getStore().integrations.saveConnection({
    ...identity,
    label: site.name,
    auth: "oauth",
    credentials: await sealJira(jiraSettings(), identity, stored),
  });
}

export function jiraSettings() {
  return {
    clientId: testEnv.JIRA_CLIENT_ID!,
    clientSecret: testEnv.JIRA_CLIENT_SECRET!,
    encryptionKey: testEnv.INTEGRATIONS_ENCRYPTION_KEY!,
  };
}

/** Bugs as Bug (with a Product), feature requests as Story, into WEB. */
export const JIRA_CONFIG: JiraDestinationConfig = {
  siteUrl: ACME.url,
  project: { id: "10001", key: "WEB", name: "Web" },
  bug: {
    issueType: { id: "10004", name: "Bug" },
    labels: ["tellfix"],
    priority: { id: "3", name: "Medium" },
    fields: [{ id: "customfield_10050", name: "Product", kind: "option", value: "100" }],
    environment: true,
  },
  feature: { issueType: { id: "10006", name: "Story" }, labels: ["idea"], fields: [], environment: false },
};

export async function makeJiraDestination(
  projectId: string,
  connectionId: string,
  over: { config?: JiraDestinationConfig; enabled?: boolean } = {},
) {
  return getStore().integrations.saveDestination({
    projectId,
    connectionId,
    provider: "jira",
    config: JIRA_CONFIG,
    enabled: true,
    ...over,
  });
}
