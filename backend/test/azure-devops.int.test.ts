import { afterEach, describe, expect, it, vi } from "vitest";

import { app } from "../src/app.ts";
import { createApp } from "../src/create-app.ts";
import { resolveDeps } from "../src/deps.ts";
import { fromEnv } from "../src/from-env.ts";
import { patExternalId } from "../src/integrations/azure-devops.ts";
import { sealToken } from "../src/integrations/tokens.ts";
import { deliverIssue, sendTicket, testTicket } from "../src/integrations/dispatch.ts";
import { getStore } from "../src/store/index.ts";
import { fakeAzureDevops, fieldOf } from "./azure-devops-fake.ts";
import { fakeGithub } from "./github-fake.ts";
import { stored, testDeps } from "./harness.ts";
import {
  ADO_CONFIG,
  REPORT_METADATA,
  authCookie,
  makeAzureDevopsConnection,
  makeAzureDevopsDestination,
  makeConnection,
  makeDestination,
  makeIssue,
  makeProject,
  makeUser,
  settled,
  teamOf,
} from "./helpers.ts";

vi.mock("../src/lib/transcription.ts", () => ({
  transcribeAudio: vi.fn(),
  transcriptionEnabled: () => false,
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

const JSON_HEADERS = { "content-type": "application/json" };

async function setup() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  return { me, project, cookie, headers: { cookie, ...JSON_HEADERS } };
}

/** The destination as the dashboard sends it: no organization, no body fields. */
const INPUT = {
  project: ADO_CONFIG.project,
  team: ADO_CONFIG.team,
  areaPath: ADO_CONFIG.areaPath,
  bug: { type: "Bug", iteration: { kind: "current" }, tags: ["tellfix"], priority: 2 },
  feature: {
    type: "User Story",
    iteration: { kind: "backlog", path: "Web" },
    tags: ["tellfix", "feature-request"],
    priority: 3,
  },
};

describe("connecting Azure DevOps with a token", () => {
  it("tries the token, then keeps it sealed and out of every response", async () => {
    const ado = fakeAzureDevops();
    const { project, headers } = await setup();
    const connect = (organization: string, token: string) =>
      app.request("/api/integrations/azure-devops/pat", {
        method: "POST",
        headers,
        body: JSON.stringify({ teamId: project.teamId, organization, token }),
      });

    const bad = await connect("https://dev.azure.com/acme", "wrong");
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(/rejected the token/);
    expect(await stored.connections(project.teamId)).toEqual([]);

    const res = await connect("https://dev.azure.com/acme/Web/_boards", "fake-pat");
    expect(res.status).toBe(201);
    const conn = await res.json();
    expect(conn).toMatchObject({
      provider: "azure-devops",
      externalId: "pat:acme",
      label: "acme",
      auth: "pat",
      status: "active",
    });
    expect(conn).not.toHaveProperty("credentials");
    expect(ado.calls.at(-1)?.path).toBe("/acme/_apis/projects?%24top=500&api-version=7.1");

    const [row] = await stored.connections(project.teamId);
    expect(row?.credentials).toMatch(/^v1\./);
    expect(row?.credentials).not.toContain("fake-pat");

    const listed = await app.request(`/api/integrations?teamId=${project.teamId}`, { headers });
    const state = (await listed.json()) as { azureDevops: unknown; connections: unknown[] };
    expect(state.azureDevops).toEqual({ available: true });
    expect(JSON.stringify(state.connections)).not.toContain("v1.");
  });

  it("reconnects the same organization in place, active again", async () => {
    fakeAzureDevops();
    const { me, project, headers } = await setup();
    const old = await makeAzureDevopsConnection(me.id, "old-token");
    await getStore().integrations.setConnectionStatus(old.id, "needs_reauth");

    const res = await app.request("/api/integrations/azure-devops/pat", {
      method: "POST",
      headers,
      body: JSON.stringify({ teamId: project.teamId, organization: "acme.visualstudio.com", token: "fake-pat" }),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ id: old.id, status: "active" });
    expect(await stored.connections(project.teamId)).toHaveLength(1);
  });

  it("refuses what isn't an organization, and another Team", async () => {
    fakeAzureDevops();
    const { project, headers } = await setup();
    const other = await makeProject((await makeUser()).id);
    const connect = (teamId: string, organization: string) =>
      app.request("/api/integrations/azure-devops/pat", {
        method: "POST",
        headers,
        body: JSON.stringify({ teamId, organization, token: "fake-pat" }),
      });
    expect((await connect(project.teamId, "https://example.com/acme")).status).toBe(400);
    expect((await connect(project.teamId, "nobody")).status).toBe(400);
    expect((await connect(other.teamId, "acme")).status).toBe(404);
  });
});

describe("Azure DevOps setup lookups", () => {
  it("lists projects, teams, the team's board and the types, as the connection", async () => {
    fakeAzureDevops();
    const { me, headers } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);
    const get = async (path: string) => {
      const res = await app.request(`/api/integrations/connections/${conn.id}/${path}`, { headers });
      expect(res.status).toBe(200);
      return res.json();
    };

    expect(await get("projects")).toEqual([{ id: "p-1", name: "Web" }]);
    expect(await get("teams?project=p-1")).toEqual([{ id: "t-1", name: "Web Team" }]);
    expect(await get("team?project=p-1&projectName=Web&team=t-1")).toMatchObject({
      defaultAreaPath: "Web\\Checkout",
      bugsBehavior: "asTasks",
      backlogIteration: "Web",
      iterations: [{ name: "Sprint 12", path: "Web\\Sprint 12", timeFrame: "current" }],
    });
    expect(await get("work-item-types?project=p-1")).toEqual([
      { name: "Bug" },
      { name: "Issue" },
      { name: "User Story" },
    ]);
    expect(await get("work-item-type?project=p-1&type=Bug")).toMatchObject({
      bodyField: "Microsoft.VSTS.TCM.ReproSteps",
      hasPriority: true,
      required: [],
    });
  });

  it("marks the connection when Azure DevOps rejects its token, and answers 409 rather than 401", async () => {
    fakeAzureDevops({ rejectAll: true });
    const { me, headers } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);

    const res = await app.request(`/api/integrations/connections/${conn.id}/projects`, { headers });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "needs_reauth" });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });

  it("is only for Azure DevOps connections", async () => {
    fakeAzureDevops();
    const { me, headers } = await setup();
    const github = await makeConnection(me.id);
    const res = await app.request(`/api/integrations/connections/${github.id}/projects`, { headers });
    expect(res.status).toBe(404);
  });

  it("rejects project, team, and type values with traversal, path separators, query, or fragment characters", async () => {
    const ado = fakeAzureDevops();
    const { me, headers } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);
    const crafted = encodeURIComponent("_apis/../../../../other-org/_apis/projects?injected=1#");

    for (const path of [
      `teams?project=${crafted}`,
      `teams?project=..`,
      `team?project=${crafted}&projectName=Web&team=t-1`,
      `team?project=p-1&projectName=Web&team=${crafted}`,
      `work-item-types?project=${crafted}`,
      `work-item-type?project=${crafted}&type=Bug`,
      `work-item-type?project=p-1&type=${crafted}`,
    ]) {
      const res = await app.request(`/api/integrations/connections/${conn.id}/${path}`, { headers });
      expect(res.status).toBe(400);
    }
    expect(ado.calls).toHaveLength(0);
  });
});

describe("saving an Azure DevOps destination", () => {
  it("fills in where each type's report goes, proves both kinds, then saves", async () => {
    const ado = fakeAzureDevops();
    const { me, project, headers } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);

    const res = await app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        connectionId: conn.id,
        config: { ...INPUT, feature: { ...INPUT.feature, type: "Issue" } },
      }),
    });
    expect(res.status).toBe(200);
    const saved = (await res.json()) as { config: typeof ADO_CONFIG };
    expect(saved.config).toMatchObject({
      organization: "acme",
      bug: {
        bodyField: "Microsoft.VSTS.TCM.ReproSteps",
        systemInfoField: "Microsoft.VSTS.TCM.SystemInfo",
        priority: 2,
      },
      feature: { type: "Issue", bodyField: "System.Description", fields: [] },
    });
    // Issue has no Priority field here, so none is kept for it.
    expect(saved.config.feature).not.toHaveProperty("priority");
    const dryRuns = ado.calls
      .filter((c) => c.path.includes("validateOnly=true"))
      .map((c) => c.path.split("$")[1]?.split("?")[0]);
    expect(dryRuns).toEqual(["Bug", "Issue"]);
    expect(ado.created()).toEqual([]);
  });

  it("answers 422 with the rule Azure DevOps names, and saves nothing", async () => {
    fakeAzureDevops({
      rule: (type, fields) =>
        type === "User Story" && fields["Custom.Product"] === undefined
          ? { status: 400, body: { message: "TF401320: Rule Error for field Product. Error code: Required." } }
          : null,
    });
    const { me, project, headers } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);
    const put = (config: unknown) =>
      app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ connectionId: conn.id, config }),
      });

    const res = await put(INPUT);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: "User Story: TF401320: Rule Error for field Product. Error code: Required.",
    });
    expect(await stored.destinations()).toEqual([]);

    const fixed = await put({
      ...INPUT,
      feature: { ...INPUT.feature, fields: [{ referenceName: "Custom.Product", value: "Web" }] },
    });
    expect(fixed.status).toBe(200);
  });

  it("refuses a GitHub connection for Azure DevOps", async () => {
    fakeAzureDevops();
    const { me, project, headers } = await setup();
    const github = await makeConnection(me.id);
    const res = await app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ connectionId: github.id, config: INPUT }),
    });
    expect(res.status).toBe(404);
  });

  it("rejects invalid project, team, and work item type identifiers with 400", async () => {
    const ado = fakeAzureDevops();
    const { me, project, headers } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);
    const crafted = "_apis/../../../../other-org/_apis/wit/workitems/$Bug?validateOnly=false#";

    for (const config of [
      { ...INPUT, project: { id: crafted, name: "Web" } },
      { ...INPUT, team: { id: crafted, name: "Web Team" } },
      { ...INPUT, bug: { ...INPUT.bug, type: crafted } },
      { ...INPUT, feature: { ...INPUT.feature, type: "User Story?x=1" } },
    ]) {
      const res = await app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ connectionId: conn.id, config }),
      });
      expect(res.status).toBe(400);
    }
    expect(ado.calls).toHaveLength(0);
  });
});

describe("delivering to Azure DevOps", () => {
  it("files a report from /ingest as a work item with its screenshot, recording and voice note attached", async () => {
    const ado = fakeAzureDevops();
    const { me, project } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);
    await makeAzureDevopsDestination(project.id, conn.id);

    const fd = new FormData();
    fd.append(
      "json",
      JSON.stringify({
        projectKey: project.key,
        kind: "bug",
        text: "Invoice total is wrong",
        metadata: {
          url: "https://app.fabrikam.example/invoices/7",
          title: "Invoice 7",
          viewport: { width: 1440, height: 900 },
          devicePixelRatio: 2,
          userAgent: "Mozilla/5.0 Chrome/130",
          language: "en-US",
          timezone: "America/New_York",
          consoleErrors: ["TypeError: total is undefined"],
          identity: { id: "u-9", name: "Ana Lima", email: "ana@fabrikam.example" },
          fields: [
            { label: "Organization", value: "Fabrikam Retail" },
            { label: "Location", value: "Downtown" },
            { label: "Tenant ID", value: "ten-1" },
            { label: "Location ID", value: "loc-3" },
          ],
        },
      }),
    );
    fd.append("screenshot", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "s.png", { type: "image/png" }));
    fd.append("video", new File([new Uint8Array(64)], "r.webm", { type: "video/webm" }));
    fd.append("audio", new File([new Uint8Array(16)], "v.webm", { type: "audio/webm" }));

    const res = await app.request("/ingest", { method: "POST", body: fd });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const [delivery] = await settled(id);
    expect(delivery).toMatchObject({
      status: "sent",
      provider: "azure-devops",
      externalId: "100",
      externalUrl: "https://dev.azure.com/acme/Web/_workitems/edit/100",
    });

    // Files upload side by side, so which request lands first can vary.
    const sizes = ado.uploads().map((c) => [new URLSearchParams(c.path.split("?")[1]).get("fileName"), c.body]);
    expect(sizes).toHaveLength(3);
    expect(Object.fromEntries(sizes)).toEqual({ "screenshot.png": 4, "recording.webm": 64, "audio.webm": 16 });
    const [item] = ado.created();
    expect(item?.type).toBe("Bug");
    const ops = item?.ops ?? [];
    const body = String(fieldOf(ops, "Microsoft.VSTS.TCM.ReproSteps"));
    expect(body).toMatch(/<img src="https:\/\/dev\.azure\.com\/acme\/p-1\/_apis\/wit\/attachments\/att-\d+"/);
    expect(body).toContain(">Watch the recording</a>");
    expect(body).toContain(">Listen to the voice note</a>");
    expect(body).not.toContain("/f/");
    for (const text of [
      "Ana Lima &lt;ana@fabrikam.example&gt;",
      "Fabrikam Retail",
      "Downtown",
      "ten-1",
      "loc-3",
      "TypeError: total is undefined",
    ]) {
      expect(body).toContain(text);
    }
    expect(fieldOf(ops, "System.IterationPath")).toBe("Web\\Sprint 12");
    expect(fieldOf(ops, "System.AreaPath")).toBe("Web\\Checkout");
    expect(fieldOf(ops, "System.Tags")).toBe("tellfix");
    expect(String(fieldOf(ops, "Microsoft.VSTS.TCM.SystemInfo"))).toContain("Chrome/130");
    const relations = ops.filter((o) => o.path === "/relations/-").map((o) => (o.value as { rel: string }).rel);
    expect(relations).toEqual(["AttachedFile", "AttachedFile", "AttachedFile", "Hyperlink"]);
  });

  it("files a feature request as the feature type, with its importance as Priority", async () => {
    const ado = fakeAzureDevops();
    const { me, project } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);
    await makeAzureDevopsDestination(project.id, conn.id);
    const issue = await makeIssue(project.id, {
      kind: "feature",
      importance: "critical",
      text: "Bulk invoice export",
      screenshotKey: null,
    });

    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery?.status).toBe("sent");
    const [item] = ado.created();
    expect(item?.type).toBe("User Story");
    expect(fieldOf(item?.ops ?? [], "Microsoft.VSTS.Common.Priority")).toBe(1);
    expect(fieldOf(item?.ops ?? [], "System.Tags")).toBe("tellfix; feature-request");
    expect(fieldOf(item?.ops ?? [], "System.IterationPath")).toBe("Web");
    expect(String(fieldOf(item?.ops ?? [], "System.Description"))).toContain("Blocking them");
  });

  it("marks a connection whose token is rejected, and stops calling until it is reconnected", async () => {
    const ado = fakeAzureDevops({ rejectAll: true });
    const { me, project } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);
    await makeAzureDevopsDestination(project.id, conn.id);
    const first = await makeIssue(project.id, { screenshotKey: null });

    const [failed] = await deliverIssue(testDeps, first.id);
    expect(failed).toMatchObject({
      status: "failed",
      error: "Azure DevOps rejected the token. Connect Azure DevOps again in Settings.",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");

    const callsBefore = ado.calls.length;
    const second = await makeIssue(project.id, { screenshotKey: null });
    const [skipped] = await deliverIssue(testDeps, second.id);
    expect(skipped?.status).toBe("failed");
    expect(ado.calls).toHaveLength(callsBefore);
  });
});

describe("retrying a delivery", () => {
  it("resends to the destination that failed, never to one the report already reached", async () => {
    const gh = fakeGithub();
    let down = true;
    const ado = fakeAzureDevops({
      rule: () => (down ? { status: 503, body: { message: "TF400898: Service unavailable" } } : null),
    });
    const { me, project, headers } = await setup();
    await makeDestination(project.id, (await makeConnection(me.id)).id);
    await makeAzureDevopsDestination(project.id, (await makeAzureDevopsConnection(me.id)).id);
    const issue = await makeIssue(project.id, { screenshotKey: null });

    const first = await deliverIssue(testDeps, issue.id);
    expect(first.map((d) => [d.provider, d.status]).sort()).toEqual([
      ["azure-devops", "failed"],
      ["github", "sent"],
    ]);

    // A retry with nothing named still skips what was sent.
    const again = await app.request(`/api/issues/${issue.id}/deliveries`, { method: "POST", headers });
    expect(again.status).toBe(200);
    expect(gh.issueCalls()).toHaveLength(1);

    down = false;
    const res = await app.request(`/api/issues/${issue.id}/deliveries`, {
      method: "POST",
      headers,
      body: JSON.stringify({ provider: "azure-devops" }),
    });
    expect(res.status).toBe(200);
    const all = (await res.json()) as Array<{ provider: string; status: string }>;
    expect(all.map((d) => [d.provider, d.status]).sort()).toEqual([
      ["azure-devops", "sent"],
      ["github", "sent"],
    ]);
    expect(gh.issueCalls()).toHaveLength(1);
    // Two refused while it was down, one filed.
    expect(ado.created()).toHaveLength(3);

    const bad = await app.request(`/api/issues/${issue.id}/deliveries`, {
      method: "POST",
      headers,
      body: JSON.stringify({ provider: "carrier-pigeon" }),
    });
    expect(bad.status).toBe(400);
  });

  it("says nothing is configured when the failed delivery's destination was removed", async () => {
    fakeAzureDevops({ rule: () => ({ status: 503, body: { message: "TF400898: Service unavailable" } }) });
    const { me, project, headers } = await setup();
    await makeAzureDevopsDestination(project.id, (await makeAzureDevopsConnection(me.id)).id);
    const issue = await makeIssue(project.id, { screenshotKey: null });
    const [failed] = await deliverIssue(testDeps, issue.id);
    expect(failed?.status).toBe("failed");

    await getStore().integrations.deleteDestination(project.id, "azure-devops");
    const res = await app.request(`/api/issues/${issue.id}/deliveries`, {
      method: "POST",
      headers,
      body: JSON.stringify({ provider: "azure-devops" }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "No destination configured" });
  });
});

describe("sending a test report", () => {
  it("creates a work item through the saved destination and links it, recording nothing", async () => {
    const ado = fakeAzureDevops();
    const { me, project, headers } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);
    await makeAzureDevopsDestination(project.id, conn.id, { enabled: false });

    const res = await app.request(`/api/projects/${project.id}/destinations/azure-devops/test`, {
      method: "POST",
      headers,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ externalId: "100", url: "https://dev.azure.com/acme/Web/_workitems/edit/100" });
    expect(String(fieldOf(ado.created()[0]?.ops ?? [], "System.Title"))).toBe("Test report from Tellfix");

    const none = await app.request(`/api/projects/${project.id}/destinations/github/test`, { method: "POST", headers });
    expect(none.status).toBe(404);
  });
});

describe("a stored token that can't be read", () => {
  // The deployment's encryption key isn't the one the token was sealed with
  // (a bad deploy, say). Nothing is marked: putting the right key back heals
  // every connection without anyone reconnecting.
  const otherKey = Buffer.alloc(32, 9).toString("base64");
  async function sealedWithOtherKey(userId: string) {
    const identity = {
      teamId: await teamOf(userId),
      provider: "azure-devops" as const,
      externalId: patExternalId("acme"),
    };
    return getStore().integrations.saveConnection({
      ...identity,
      label: "acme",
      auth: "pat",
      credentials: await sealToken(otherKey, identity, "fake-pat"),
    });
  }

  it("answers a lookup with 409 rather than 500, logs it, and marks nothing", async () => {
    const ado = fakeAzureDevops();
    const { me, headers } = await setup();
    const conn = await sealedWithOtherKey(me.id);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await app.request(`/api/integrations/connections/${conn.id}/projects`, { headers });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: "credentials_unreadable",
      error: expect.stringContaining("INTEGRATIONS_ENCRYPTION_KEY"),
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("active");
    expect(ado.calls).toHaveLength(0);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("CANNOT READ"), expect.anything());
    error.mockRestore();
  });

  it("answers saving a destination through it with 409, and marks nothing", async () => {
    fakeAzureDevops();
    const { me, project, headers } = await setup();
    const conn = await sealedWithOtherKey(me.id);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ connectionId: conn.id, config: INPUT }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "credentials_unreadable" });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("active");
    error.mockRestore();
  });

  it("fails a delivery naming the key, and delivers once the key is right again", async () => {
    const ado = fakeAzureDevops();
    const { me, project } = await setup();
    const conn = await sealedWithOtherKey(me.id);
    await makeAzureDevopsDestination(project.id, conn.id);
    const issue = await makeIssue(project.id, { screenshotKey: null });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const [failed] = await deliverIssue(testDeps, issue.id);
    expect(failed).toMatchObject({ status: "failed", error: expect.stringContaining("INTEGRATIONS_ENCRYPTION_KEY") });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("active");
    expect(ado.calls).toHaveLength(0);

    // The key the token was sealed with is back.
    const restored = resolveDeps({
      ...fromEnv(),
      integrations: { azureDevops: { encryptionKey: otherKey, url: testDeps.integrations.azureDevops?.url } },
    });
    const [sent] = await deliverIssue(restored, issue.id, { force: true });
    expect(sent).toMatchObject({ status: "sent" });
    error.mockRestore();
  });
});

describe("a rejection that lands after a reconnect", () => {
  it("leaves the new token active", async () => {
    fakeAzureDevops({ rejectAll: true });
    const { me, project } = await setup();
    const before = await makeAzureDevopsConnection(me.id, "old-token");
    const dest = await makeAzureDevopsDestination(project.id, before.id);
    // Someone pastes a new token while a send with the old one is in flight.
    await makeAzureDevopsConnection(me.id, "new-token");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await sendTicket(testDeps, dest, before, testTicket("https://dash.test", project), project);
    expect(result).toMatchObject({ ok: false, status: 401 });
    expect((await getStore().integrations.getConnection(before.id))?.status).toBe("active");
    error.mockRestore();
  });
});

describe("pause toggle and two-way status sync", () => {
  it("saves paused destinations, skips automatic delivery, and allows manual send", async () => {
    const ado = fakeAzureDevops();
    const { me, project, headers } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);

    const saved = await app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ connectionId: conn.id, config: INPUT, enabled: false }),
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ enabled: false });

    const issue = await makeIssue(project.id, { screenshotKey: null });
    expect(await deliverIssue(testDeps, issue.id)).toEqual([]);
    expect(ado.created()).toHaveLength(0);

    const manual = await app.request(`/api/issues/${issue.id}/deliveries`, {
      method: "POST",
      headers,
      body: JSON.stringify({ provider: "azure-devops" }),
    });
    expect(manual.status).toBe(200);
    expect(ado.created()).toHaveLength(1);
  });

  it("discovers states, provisions and cleans up Service Hooks, and never leaks secrets in destination listings", async () => {
    const ado = fakeAzureDevops();
    const { me, project, headers } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);

    const saved = await app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ connectionId: conn.id, config: { ...INPUT, syncStatus: true }, enabled: true }),
    });
    expect(saved.status).toBe(200);
    const body = (await saved.json()) as {
      config: {
        syncStatus?: boolean;
        bug: { doneState?: string; reopenState?: string; states?: Array<{ name: string; category: string }> };
        hook?: { id?: string; secret?: string };
      };
    };
    expect(body.config.syncStatus).toBe(true);
    expect(body.config.bug.doneState).toBe("Closed");
    expect(body.config.bug.reopenState).toBe("New");
    expect(body.config.bug.states?.find((s) => s.name === "Resolved")?.category).toBe("Resolved");
    expect(body.config.hook?.id).toBe("hook-1");
    expect(body.config.hook?.secret).toBeUndefined();
    expect(ado.hooks()).toHaveLength(1);

    // Destination listing also strips the secret.
    const listed = await app.request(`/api/projects/${project.id}/destinations`, { headers });
    expect(JSON.stringify(await listed.json())).not.toContain("secret");

    // Admin can fetch webhook setup.
    const setupRes = await app.request(`/api/projects/${project.id}/destinations/azure-devops/webhook`, { headers });
    expect(setupRes.status).toBe(200);
    const setupBody = (await setupRes.json()) as { url: string; secret: string; registered: boolean };
    expect(setupBody.registered).toBe(true);
    expect(setupBody.url).toContain(`/webhooks/azure-devops/${project.id}`);
    expect(setupBody.secret).toMatch(/^[0-9a-f]{64}$/);

    // Re-saving the same project keeps the existing hook without creating a second one.
    await app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ connectionId: conn.id, config: { ...INPUT, syncStatus: true }, enabled: true }),
    });
    expect(ado.hooks()).toHaveLength(1);
    expect(ado.deletedHooks()).toEqual([]);

    // Disabling sync deletes the Service Hook.
    await app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ connectionId: conn.id, config: { ...INPUT, syncStatus: false }, enabled: true }),
    });
    expect(ado.hooks()).toHaveLength(0);
    expect(ado.deletedHooks()).toEqual(["hook-1"]);

    // Re-enabling creates a fresh hook; deleting the destination deletes it.
    await app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ connectionId: conn.id, config: { ...INPUT, syncStatus: true }, enabled: true }),
    });
    expect(ado.hooks()).toHaveLength(1);
    await app.request(`/api/projects/${project.id}/destinations/azure-devops`, { method: "DELETE", headers });
    expect(ado.hooks()).toHaveLength(0);
    expect(ado.deletedHooks()).toEqual(["hook-1", "hook-2"]);

    // Disconnecting the connection also deletes any Service Hook.
    await app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ connectionId: conn.id, config: { ...INPUT, syncStatus: true }, enabled: true }),
    });
    expect(ado.hooks()).toHaveLength(1);
    await app.request(`/api/integrations/connections/${conn.id}`, { method: "DELETE", headers });
    expect(ado.hooks()).toHaveLength(0);
    expect(ado.deletedHooks()).toEqual(["hook-1", "hook-2", "hook-3"]);
  });

  it("falls back cleanly to manual webhook setup when the PAT lacks Service Hooks scope", async () => {
    const ado = fakeAzureDevops({ rejectHooks: 403 });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { me, project, headers } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);

    const saved = await app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ connectionId: conn.id, config: { ...INPUT, syncStatus: true }, enabled: true }),
    });
    expect(saved.status).toBe(200);
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("active");

    const setupRes = await app.request(`/api/projects/${project.id}/destinations/azure-devops/webhook`, { headers });
    expect(setupRes.status).toBe(200);
    const setupBody = (await setupRes.json()) as { url: string; secret: string; registered: boolean };
    expect(setupBody.registered).toBe(false);
    expect(setupBody.secret).toMatch(/^[0-9a-f]{64}$/);

    // Outbound sync still works even without an auto-registered hook.
    const issue = await makeIssue(project.id, { screenshotKey: null });
    await deliverIssue(testDeps, issue.id);
    const closed = await app.request(`/api/issues/${issue.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ status: "resolved" }),
    });
    expect(closed.status).toBe(200);
    await vi.waitFor(() => expect(ado.stateOf(100)).toBe("Closed"));
    warn.mockRestore();
  });

  it("pushes outbound close/reopen on single and bulk triage, skipping in_progress", async () => {
    const ado = fakeAzureDevops({
      states: {
        Bug: [
          { name: "To Do", category: "Proposed" },
          { name: "Doing", category: "InProgress" },
          { name: "Done", category: "Completed" },
        ],
        "User Story": [
          { name: "To Do", category: "Proposed" },
          { name: "Doing", category: "InProgress" },
          { name: "Done", category: "Completed" },
        ],
      },
    });
    const { me, project, headers } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);
    await app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ connectionId: conn.id, config: { ...INPUT, syncStatus: true }, enabled: true }),
    });

    const a = await makeIssue(project.id, { screenshotKey: null });
    const b = await makeIssue(project.id, { screenshotKey: null });
    await deliverIssue(testDeps, a.id);
    await deliverIssue(testDeps, b.id);
    expect(ado.stateOf(100)).toBe("To Do");
    expect(ado.stateOf(101)).toBe("To Do");

    // Intermediate in_progress does not push.
    const inProg = await app.request(`/api/issues/${a.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ status: "in_progress" }),
    });
    expect(inProg.status).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    expect(ado.stateOf(100)).toBe("To Do");

    // Single close pushes Done.
    const closed = await app.request(`/api/issues/${a.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ status: "closed", closeReason: "wont_fix" }),
    });
    expect(closed.status).toBe(200);
    await vi.waitFor(() => expect(ado.stateOf(100)).toBe("Done"));

    // Single reopen pushes To Do.
    const reopened = await app.request(`/api/issues/${a.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ status: "open" }),
    });
    expect(reopened.status).toBe(200);
    await vi.waitFor(() => expect(ado.stateOf(100)).toBe("To Do"));

    // Bulk resolve pushes both.
    const bulk = await app.request("/api/issues", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ ids: [a.id, b.id], patch: { status: "resolved" } }),
    });
    expect(bulk.status).toBe(200);
    await vi.waitFor(() => {
      expect(ado.stateOf(100)).toBe("Done");
      expect(ado.stateOf(101)).toBe("Done");
    });
  });

  async function setupServiceHook() {
    const ado = fakeAzureDevops();
    const { me, project, headers } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);
    await app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ connectionId: conn.id, config: { ...INPUT, syncStatus: true }, enabled: true }),
    });
    const { secret } = (await (
      await app.request(`/api/projects/${project.id}/destinations/azure-devops/webhook`, { headers })
    ).json()) as { secret: string };
    return { ado, project, secret };
  }

  it("handles inbound Service Hook webhooks with secret verification, live state fetch, and echo-loop prevention", async () => {
    const { ado, project, secret } = await setupServiceHook();
    const issue = await makeIssue(project.id, { screenshotKey: null });
    await deliverIssue(testDeps, issue.id);

    const payload = {
      eventType: "workitem.updated",
      resource: {
        workItemId: 100,
        fields: { "System.State": { oldValue: "New", newValue: "Closed" } },
      },
    };

    // Wrong or missing secret is rejected.
    const noSecret = await app.request(`/webhooks/azure-devops/${project.id}`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    });
    expect(noSecret.status).toBe(401);

    const badSecret = await app.request(`/webhooks/azure-devops/${project.id}`, {
      method: "POST",
      headers: { ...JSON_HEADERS, "x-tellfix-secret": "wrong" },
      body: JSON.stringify(payload),
    });
    expect(badSecret.status).toBe(401);

    // Live work item is still "New" in ADO, so even though payload says "Closed", report stays new.
    const spoofed = await app.request(`/webhooks/azure-devops/${project.id}`, {
      method: "POST",
      headers: { ...JSON_HEADERS, "x-tellfix-secret": secret },
      body: JSON.stringify(payload),
    });
    expect(spoofed.status).toBe(200);
    expect((await getStore().issues.get(issue.id))?.status).toBe("new");

    // Move live work item to Resolved (done category) and send webhook -> report resolves, no echo PATCH.
    ado.setState(100, "Resolved");
    const patchCountBefore = ado.calls.filter((c) => c.method === "PATCH").length;
    const closedRes = await app.request(`/webhooks/azure-devops/${project.id}`, {
      method: "POST",
      headers: { ...JSON_HEADERS, "x-tellfix-secret": secret },
      body: JSON.stringify(payload),
    });
    expect(closedRes.status).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    expect((await getStore().issues.get(issue.id))?.status).toBe("resolved");
    expect(ado.calls.filter((c) => c.method === "PATCH")).toHaveLength(patchCountBefore);

    // Move live work item back to Active -> report reopens, still no echo PATCH.
    ado.setState(100, "Active");
    const reopenRes = await app.request(`/webhooks/azure-devops/${project.id}`, {
      method: "POST",
      headers: { ...JSON_HEADERS, "x-tellfix-secret": secret },
      body: JSON.stringify(payload),
    });
    expect(reopenRes.status).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    expect((await getStore().issues.get(issue.id))?.status).toBe("open");
    expect(ado.calls.filter((c) => c.method === "PATCH")).toHaveLength(patchCountBefore);
  });

  it("emails the reporter once when a work item resolves, even if the Service Hook is delivered twice", async () => {
    const recipients: string[] = [];
    const withMail = createApp({
      ...fromEnv(),
      emailer: {
        send: async ({ to }) => {
          recipients.push(to);
          return { id: "msg_1" };
        },
      },
    });
    const { ado, project, secret } = await setupServiceHook();
    await getStore().projects.update(project.id, { sendResolutionEmail: true });
    const issue = await makeIssue(project.id, { screenshotKey: null, metadata: REPORT_METADATA });
    await deliverIssue(testDeps, issue.id);
    ado.setState(100, "Resolved");

    const send = async () => {
      const pending: Promise<unknown>[] = [];
      const res = await withMail.request(
        `/webhooks/azure-devops/${project.id}`,
        {
          method: "POST",
          headers: { ...JSON_HEADERS, "x-tellfix-secret": secret },
          body: JSON.stringify({
            eventType: "workitem.updated",
            resource: { workItemId: 100, fields: { "System.State": { oldValue: "New", newValue: "Resolved" } } },
          }),
        },
        undefined,
        { waitUntil: (task) => pending.push(task), passThroughOnException() {}, props: undefined },
      );
      expect(res.status).toBe(200);
      await Promise.all(pending);
    };

    await send();
    const resolved = await getStore().issues.get(issue.id);
    expect(resolved?.status).toBe("resolved");
    expect(recipients).toEqual([REPORT_METADATA.identity.email]);
    expect(resolved?.resolutionEmailSentAt).toBeTruthy();

    await send();
    expect(recipients).toEqual([REPORT_METADATA.identity.email]);
  });

  it("finds the report among this destination's work items only: the same number elsewhere is another item", async () => {
    // Another Team's destination filed its own work item 100 first.
    const other = await setup();
    const otherConn = await makeAzureDevopsConnection(other.me.id);
    const otherDest = await makeAzureDevopsDestination(other.project.id, otherConn.id, {
      config: { ...ADO_CONFIG, syncStatus: true },
    });
    const otherIssue = await makeIssue(other.project.id, { screenshotKey: null });
    const claim = await getStore().integrations.claimDelivery({
      issueId: otherIssue.id,
      destinationId: otherDest.id,
      provider: "azure-devops",
      retry: false,
      now: new Date(),
    });
    await getStore().integrations.finishDelivery(claim!, {
      ok: true,
      externalId: "100",
      url: "https://dev.azure.com/acme/Web/_workitems/edit/100",
    });

    const ado = fakeAzureDevops();
    const { me, project, headers } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);
    await app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ connectionId: conn.id, config: { ...INPUT, syncStatus: true }, enabled: true }),
    });
    const { secret } = (await (
      await app.request(`/api/projects/${project.id}/destinations/azure-devops/webhook`, { headers })
    ).json()) as { secret: string };
    const issue = await makeIssue(project.id, { screenshotKey: null });
    await deliverIssue(testDeps, issue.id);

    ado.setState(100, "Closed");
    const res = await app.request(`/webhooks/azure-devops/${project.id}`, {
      method: "POST",
      headers: { ...JSON_HEADERS, "x-tellfix-secret": secret },
      body: JSON.stringify({
        eventType: "workitem.updated",
        resource: { id: 7, workItemId: 100, fields: { "System.State": { oldValue: "New", newValue: "Closed" } } },
      }),
    });
    expect(res.status).toBe(200);
    expect((await getStore().issues.get(issue.id))?.status).toBe("resolved");
    expect((await getStore().issues.get(otherIssue.id))?.status).toBe("new");
  });

  it("reads the work item's number, never the update's, from the event", async () => {
    const ado = fakeAzureDevops();
    const { me, project, headers } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);
    await app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ connectionId: conn.id, config: { ...INPUT, syncStatus: true }, enabled: true }),
    });
    const { secret } = (await (
      await app.request(`/api/projects/${project.id}/destinations/azure-devops/webhook`, { headers })
    ).json()) as { secret: string };
    const issue = await makeIssue(project.id, { screenshotKey: null });
    await deliverIssue(testDeps, issue.id);
    ado.setState(100, "Closed");
    const send = (resource: Record<string, unknown>) =>
      app.request(`/webhooks/azure-devops/${project.id}`, {
        method: "POST",
        headers: { ...JSON_HEADERS, "x-tellfix-secret": secret },
        body: JSON.stringify({
          eventType: "workitem.updated",
          resource: { ...resource, fields: { "System.State": {} } },
        }),
      });

    // `id` alone is the update's number: nothing is looked up by it.
    expect((await send({ id: 100 })).status).toBe(200);
    expect((await getStore().issues.get(issue.id))?.status).toBe("new");
    // The revision carries the work item's.
    expect((await send({ id: 3, revision: { id: 100 } })).status).toBe(200);
    expect((await getStore().issues.get(issue.id))?.status).toBe("resolved");
  });

  it("with sync off, moves nothing either way and refuses the Service Hook", async () => {
    const ado = fakeAzureDevops();
    const { me, project, headers } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);
    const save = (syncStatus: boolean) =>
      app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ connectionId: conn.id, config: { ...INPUT, syncStatus }, enabled: true }),
      });
    await save(true);
    const { secret } = (await (
      await app.request(`/api/projects/${project.id}/destinations/azure-devops/webhook`, { headers })
    ).json()) as { secret: string };
    const issue = await makeIssue(project.id, { screenshotKey: null });
    await deliverIssue(testDeps, issue.id);
    expect((await save(false)).status).toBe(200);

    // Tellfix to Azure DevOps: the work item stays.
    const resolved = await app.request(`/api/issues/${issue.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ status: "resolved" }),
    });
    expect(resolved.status).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    expect(ado.stateOf(100)).toBe("New");

    // Azure DevOps to Tellfix: the old hook's secret no longer opens the door.
    ado.setState(100, "Active");
    const res = await app.request(`/webhooks/azure-devops/${project.id}`, {
      method: "POST",
      headers: { ...JSON_HEADERS, "x-tellfix-secret": secret },
      body: JSON.stringify({
        eventType: "workitem.updated",
        resource: { workItemId: 100, fields: { "System.State": {} } },
      }),
    });
    expect(res.status).toBe(401);
    expect((await getStore().issues.get(issue.id))?.status).toBe("resolved");
  });

  it("moves a work item changed to another type through that type's own states", async () => {
    const ado = fakeAzureDevops();
    const { me, project, headers } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);
    await app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ connectionId: conn.id, config: { ...INPUT, syncStatus: true }, enabled: true }),
    });
    const issue = await makeIssue(project.id, { screenshotKey: null });
    await deliverIssue(testDeps, issue.id);
    // Someone made the Bug an Issue (To Do / Doing / Done), which has no "Closed" or "New".
    ado.setType(100, "Issue");
    ado.setState(100, "Doing");

    const patch = (status: string) =>
      app.request(`/api/issues/${issue.id}`, { method: "PATCH", headers, body: JSON.stringify({ status }) });
    expect((await patch("resolved")).status).toBe(200);
    await vi.waitFor(() => expect(ado.stateOf(100)).toBe("Done"));
    expect((await patch("open")).status).toBe(200);
    await vi.waitFor(() => expect(ado.stateOf(100)).toBe("To Do"));
  });

  it("saves without the states when Azure DevOps can't list them, and never asks with sync off", async () => {
    const ado = fakeAzureDevops({ failStates: 404 });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { me, project, headers } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);
    const save = (syncStatus: boolean) =>
      app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ connectionId: conn.id, config: { ...INPUT, syncStatus }, enabled: true }),
      });

    const on = await save(true);
    expect(on.status).toBe(200);
    const body = (await on.json()) as { config: { bug: { states?: unknown; doneState?: string } } };
    expect(body.config.bug.states).toBeUndefined();
    expect(body.config.bug.doneState).toBeUndefined();

    const asked = ado.calls.filter((c) => c.path.endsWith("/states?api-version=7.1")).length;
    expect(asked).toBeGreaterThan(0);
    expect((await save(false)).status).toBe(200);
    expect(ado.calls.filter((c) => c.path.endsWith("/states?api-version=7.1"))).toHaveLength(asked);
    warn.mockRestore();
  });

  it("makes the Service Hook again on a re-save when Azure DevOps deleted or disabled it", async () => {
    const ado = fakeAzureDevops();
    const { me, project, headers } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);
    const save = async () => {
      const res = await app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ connectionId: conn.id, config: { ...INPUT, syncStatus: true }, enabled: true }),
      });
      return ((await res.json()) as { config: { hook?: { id?: string } } }).config.hook?.id;
    };
    expect(await save()).toBe("hook-1");
    ado.breakHook("hook-1", "gone");
    expect(await save()).toBe("hook-2");
    ado.breakHook("hook-2", "disabledBySystem");
    expect(await save()).toBe("hook-3");
    // The disabled one is taken away rather than left behind.
    expect(ado.hooks().map((h) => h.id)).toEqual(["hook-3"]);
    expect(await save()).toBe("hook-3");
  });

  it("takes away the Service Hook it just made when the destination can't be saved", async () => {
    const ado = fakeAzureDevops();
    const { me, project, headers } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);
    const failing = vi
      .spyOn(getStore().integrations, "saveDestination")
      .mockRejectedValueOnce(new Error("database went away"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await app.request(`/api/projects/${project.id}/destinations/azure-devops`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ connectionId: conn.id, config: { ...INPUT, syncStatus: true }, enabled: true }),
    });
    expect(res.status).toBe(500);
    expect(ado.deletedHooks()).toEqual(["hook-1"]);
    expect(ado.hooks()).toEqual([]);
    failing.mockRestore();
    error.mockRestore();
  });

  it("keeps legacy destinations without syncStatus or discovered states working", async () => {
    const ado = fakeAzureDevops();
    const { me, project, headers } = await setup();
    const conn = await makeAzureDevopsConnection(me.id);
    // Saved directly in store without syncStatus, doneState, reopenState, stateCategories, or hook.
    await makeAzureDevopsDestination(project.id, conn.id);

    const issue = await makeIssue(project.id, { screenshotKey: null });
    await deliverIssue(testDeps, issue.id);
    const resolved = await app.request(`/api/issues/${issue.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ status: "resolved" }),
    });
    expect(resolved.status).toBe(200);
    await vi.waitFor(() => expect(ado.stateOf(100)).toBe("Closed"));
  });
});
