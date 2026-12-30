import type { Issue, IssueEvent, ProjectTag, TriageRule } from "@tellfix/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { app } from "../src/app.ts";
import * as dispatchModule from "../src/integrations/dispatch.ts";
import { getStore } from "../src/store/index.ts";
import { requireModule } from "../src/store/modules.ts";
import { fakeGithub } from "./github-fake.ts";
import { stored, testDeps } from "./harness.ts";
import {
  addMember,
  authCookie,
  makeConnection,
  makeDestination,
  makeIssue,
  makeProject,
  makeSlackConnection,
  makeSlackDestination,
  makeTeam,
  makeTeamProject,
  makeUser,
} from "./helpers.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

function jsonReq(path: string, method: string, cookie: string, body?: unknown) {
  return app.request(path, {
    method,
    headers: { cookie, ...(body !== undefined && { "content-type": "application/json" }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

function ingestReport(
  projectKey: string,
  over: {
    kind?: "bug" | "feature";
    text?: string;
    metadata?: Record<string, unknown>;
  } = {},
) {
  const fd = new FormData();
  const payload = {
    projectKey,
    kind: over.kind ?? "bug",
    text: over.text ?? "Checkout failed",
    metadata: {
      url: "https://app.acme.test/checkout/pay",
      title: "Checkout",
      viewport: { width: 1280, height: 720 },
      devicePixelRatio: 1,
      userAgent: "UA",
      language: "en",
      timezone: "UTC",
      consoleErrors: ["TypeError: undefined is not a function"],
      identity: { email: "vip@enterprise.io" },
      fields: [{ label: "Plan", value: "Enterprise" }],
      ...over.metadata,
    },
  };
  fd.append("json", JSON.stringify(payload));
  fd.append("screenshot", new File([PNG], "s.png", { type: "image/png" }));
  return app.request("/ingest", { method: "POST", body: fd });
}

describe("project triage rules", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("supports CRUD, reordering, and enforces admin-only writes with read-only access for members", async () => {
    const owner = await makeUser("owner@acme.test");
    const member = await makeUser("member@acme.test");
    const team = await makeTeam(owner.id, "Acme");
    await addMember(team.id, member.id, "member");
    const project = await makeTeamProject(team.id);

    const ownerCookie = await authCookie(owner.id);
    const memberCookie = await authCookie(member.id);

    // Create two rules
    const r1Res = await jsonReq(`/api/projects/${project.id}/triage-rules`, "POST", ownerCookie, {
      name: "Checkout bugs",
      conditions: [{ field: "url", operator: "contains", value: "/checkout" }],
      actions: { priority: "urgent", assigneeId: member.id },
      stopOnMatch: false,
    });
    expect(r1Res.status).toBe(201);
    const r1 = (await r1Res.json()) as TriageRule;
    expect(r1.position).toBe(0);
    expect(r1.enabled).toBe(true);
    expect(r1.actions.priority).toBe("urgent");
    expect(r1.actions.assigneeId).toBe(member.id);

    const r2Res = await jsonReq(`/api/projects/${project.id}/triage-rules`, "POST", ownerCookie, {
      name: "Feature requests",
      conditions: [{ field: "kind", operator: "is", value: "feature" }],
      actions: { priority: "low" },
      delivery: { mode: "suppress" },
      stopOnMatch: true,
    });
    expect(r2Res.status).toBe(201);
    const r2 = (await r2Res.json()) as TriageRule;
    expect(r2.position).toBe(1);

    // Member can read rules, cannot mutate
    const memberGet = await app.request(`/api/projects/${project.id}/triage-rules`, {
      headers: { cookie: memberCookie },
    });
    expect(memberGet.status).toBe(200);
    const memberList = (await memberGet.json()) as TriageRule[];
    expect(memberList.map((r) => r.id)).toEqual([r1.id, r2.id]);

    expect(
      (
        await jsonReq(`/api/projects/${project.id}/triage-rules`, "POST", memberCookie, {
          name: "Unauthorized",
          conditions: [{ field: "kind", operator: "is", value: "bug" }],
          actions: { priority: "low" },
        })
      ).status,
    ).toBe(403);

    expect(
      (await jsonReq(`/api/projects/${project.id}/triage-rules/${r1.id}`, "PATCH", memberCookie, { enabled: false }))
        .status,
    ).toBe(403);

    expect((await jsonReq(`/api/projects/${project.id}/triage-rules/${r1.id}`, "DELETE", memberCookie)).status).toBe(
      403,
    );

    expect(
      (
        await jsonReq(`/api/projects/${project.id}/triage-rules/reorder`, "PUT", memberCookie, {
          ruleIds: [r2.id, r1.id],
        })
      ).status,
    ).toBe(403);

    // Admin reorders rules
    const reorderRes = await jsonReq(`/api/projects/${project.id}/triage-rules/reorder`, "PUT", ownerCookie, {
      ruleIds: [r2.id, r1.id],
    });
    expect(reorderRes.status).toBe(200);
    const reordered = (await reorderRes.json()) as TriageRule[];
    expect(reordered.map((r) => [r.id, r.position])).toEqual([
      [r2.id, 0],
      [r1.id, 1],
    ]);

    // Admin updates a rule
    const patchRes = await jsonReq(`/api/projects/${project.id}/triage-rules/${r1.id}`, "PATCH", ownerCookie, {
      name: "Critical checkout bugs",
      enabled: false,
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as TriageRule;
    expect(patched.name).toBe("Critical checkout bugs");
    expect(patched.enabled).toBe(false);

    // Admin deletes a rule
    const delRes = await jsonReq(`/api/projects/${project.id}/triage-rules/${r2.id}`, "DELETE", ownerCookie);
    expect(delRes.status).toBe(200);

    const finalList = (await (
      await app.request(`/api/projects/${project.id}/triage-rules`, { headers: { cookie: ownerCookie } })
    ).json()) as TriageRule[];
    expect(finalList.map((r) => r.id)).toEqual([r1.id]);
  });

  it("validates targets, empty effects, condition cap (10), and active rules cap (25)", async () => {
    const owner = await makeUser("owner@acme.test");
    const outsider = await makeUser("outsider@other.test");
    const project = await makeProject(owner.id);
    const otherProject = await makeProject(outsider.id);
    const cookie = await authCookie(owner.id);
    const outsiderCookie = await authCookie(outsider.id);

    // Create tag on other project
    const otherTagRes = await jsonReq(`/api/projects/${otherProject.id}/tags`, "POST", outsiderCookie, {
      name: "Other",
    });
    const otherTag = (await otherTagRes.json()) as ProjectTag;

    const bugCond = [{ field: "kind", operator: "is", value: "bug" }];

    // Empty effect rejected
    const noEffect = await jsonReq(`/api/projects/${project.id}/triage-rules`, "POST", cookie, {
      name: "No-op",
      conditions: bugCond,
      actions: {},
      delivery: { mode: "default" },
    });
    expect(noEffect.status).toBe(400);

    // Non-member assignee rejected
    const badAssignee = await jsonReq(`/api/projects/${project.id}/triage-rules`, "POST", cookie, {
      name: "Bad assignee",
      conditions: bugCond,
      actions: { assigneeId: outsider.id },
    });
    expect(badAssignee.status).toBe(400);

    // Cross-project tag rejected
    const badTag = await jsonReq(`/api/projects/${project.id}/triage-rules`, "POST", cookie, {
      name: "Bad tag",
      conditions: bugCond,
      actions: { tagIds: [otherTag.id] },
    });
    expect(badTag.status).toBe(400);

    // Unknown destination rejected
    const badDest = await jsonReq(`/api/projects/${project.id}/triage-rules`, "POST", cookie, {
      name: "Bad dest",
      conditions: bugCond,
      actions: {},
      delivery: { mode: "only", destinationIds: ["nonexistent-dest"] },
    });
    expect(badDest.status).toBe(400);

    // > 10 conditions rejected
    const tooManyConds = await jsonReq(`/api/projects/${project.id}/triage-rules`, "POST", cookie, {
      name: "Too many conditions",
      conditions: Array.from({ length: 11 }, (_, i) => ({ field: "url", operator: "contains", value: `/p${i}` })),
      actions: { priority: "high" },
    });
    expect(tooManyConds.status).toBe(400);

    // Create 25 active rules
    for (let i = 0; i < 25; i++) {
      const res = await jsonReq(`/api/projects/${project.id}/triage-rules`, "POST", cookie, {
        name: `Rule ${i + 1}`,
        conditions: bugCond,
        actions: { priority: "low" },
      });
      expect(res.status).toBe(201);
    }

    // 26th active rule rejected
    const overCap = await jsonReq(`/api/projects/${project.id}/triage-rules`, "POST", cookie, {
      name: "Rule 26 active",
      conditions: bugCond,
      actions: { priority: "low" },
    });
    expect(overCap.status).toBe(400);

    // 26th rule allowed when disabled
    const disabledRes = await jsonReq(`/api/projects/${project.id}/triage-rules`, "POST", cookie, {
      name: "Rule 26 disabled",
      enabled: false,
      conditions: bugCond,
      actions: { priority: "low" },
    });
    expect(disabledRes.status).toBe(201);
    const disabledRule = (await disabledRes.json()) as TriageRule;

    // Enabling the 26th rule while 25 are active is rejected
    const enableOverCap = await jsonReq(
      `/api/projects/${project.id}/triage-rules/${disabledRule.id}`,
      "PATCH",
      cookie,
      {
        enabled: true,
      },
    );
    expect(enableOverCap.status).toBe(400);
  });

  it("evaluates rules on ingest, sets assignee/priority/tags, and records system activity events naming each rule", async () => {
    const owner = await makeUser("owner@acme.test");
    const engineer = await makeUser("eng@acme.test");
    const team = await makeTeam(owner.id, "Acme");
    await addMember(team.id, engineer.id, "member");
    const project = await makeTeamProject(team.id);
    const cookie = await authCookie(owner.id);

    const billingTag = (await (
      await jsonReq(`/api/projects/${project.id}/tags`, "POST", cookie, { name: "Billing" })
    ).json()) as ProjectTag;
    const vipTag = (await (
      await jsonReq(`/api/projects/${project.id}/tags`, "POST", cookie, { name: "Enterprise VIP" })
    ).json()) as ProjectTag;

    // Rule 1: checkout + console errors -> high priority + Billing tag + assign engineer
    const r1 = await jsonReq(`/api/projects/${project.id}/triage-rules`, "POST", cookie, {
      name: "Checkout Errors",
      conditions: [
        { field: "url", operator: "contains", value: "/checkout" },
        { field: "console_errors", operator: "present" },
      ],
      actions: { priority: "high", assigneeId: engineer.id, tagIds: [billingTag.id] },
      stopOnMatch: false,
    });
    expect(r1.status).toBe(201);

    // Rule 2: enterprise domain + Plan=Enterprise -> upgrade to urgent + Enterprise VIP tag
    const r2 = await jsonReq(`/api/projects/${project.id}/triage-rules`, "POST", cookie, {
      name: "Enterprise Escalation",
      conditions: [
        { field: "reporter_email", operator: "domain_is", value: "enterprise.io" },
        { field: "custom_field", label: "Plan", operator: "equals", value: "Enterprise" },
      ],
      actions: { priority: "urgent", tagIds: [vipTag.id] },
      stopOnMatch: true,
    });
    expect(r2.status).toBe(201);

    // Rule 3: should not run because Rule 2 has stopOnMatch: true
    const r3 = await jsonReq(`/api/projects/${project.id}/triage-rules`, "POST", cookie, {
      name: "Fallback Low",
      conditions: [{ field: "kind", operator: "is", value: "bug" }],
      actions: { priority: "low" },
    });
    expect(r3.status).toBe(201);

    const ingestRes = await ingestReport(project.key);
    if (ingestRes.status !== 201) {
      throw new Error(`Ingest failed (${ingestRes.status}): ${await ingestRes.text()}`);
    }
    const { id } = (await ingestRes.json()) as { id: string };

    // Verify issue state
    const issueRes = await app.request(`/api/issues/${id}`, { headers: { cookie } });
    expect(issueRes.status).toBe(200);
    const issue = (await issueRes.json()) as Issue;
    expect(issue.priority).toBe("urgent");
    expect(issue.assignee?.id).toBe(engineer.id);
    expect(issue.tags?.map((t) => t.name).sort()).toEqual(["Billing", "Enterprise VIP"]);

    // Verify activity events record system actor (null) and ruleName
    const eventsRes = await app.request(`/api/issues/${id}/activity`, { headers: { cookie } });
    expect(eventsRes.status).toBe(200);
    const events = (await eventsRes.json()) as IssueEvent[];

    const assigneeEvent = events.find((e) => e.kind === "assignee");
    expect(assigneeEvent).toMatchObject({
      kind: "assignee",
      from: null,
      to: engineer.name ?? engineer.email,
      ruleName: "Checkout Errors",
    });
    expect(assigneeEvent?.actor).toBeUndefined();

    const priorityEvent = events.find((e) => e.kind === "priority");
    expect(priorityEvent).toMatchObject({
      kind: "priority",
      from: "none",
      to: "urgent",
      ruleName: "Enterprise Escalation",
    });
    expect(priorityEvent?.actor).toBeUndefined();

    const tagsEvent = events.find((e) => e.kind === "tags");
    expect(tagsEvent).toMatchObject({
      kind: "tags",
      from: null,
      to: "Billing, Enterprise VIP",
      ruleName: "Checkout Errors, Enterprise Escalation",
    });
    expect(tagsEvent?.actor).toBeUndefined();
  });

  it("applies delivery suppress and destination subset on ingest while keeping manual send working", async () => {
    const owner = await makeUser("owner@acme.test");
    const project = await makeProject(owner.id);
    const cookie = await authCookie(owner.id);

    const ghConn = await makeConnection(owner.id);
    const ghDest = await makeDestination(project.id, ghConn.id);
    const slackConn = await makeSlackConnection(owner.id);
    const slackDest = await makeSlackDestination(project.id, slackConn.id);

    const deliverSpy = vi.spyOn(dispatchModule, "deliverIssue").mockResolvedValue([]);

    // Rule 1: feature requests suppress automatic delivery
    expect(
      (
        await jsonReq(`/api/projects/${project.id}/triage-rules`, "POST", cookie, {
          name: "Suppress features",
          conditions: [{ field: "kind", operator: "is", value: "feature" }],
          actions: {},
          delivery: { mode: "suppress" },
          stopOnMatch: true,
        })
      ).status,
    ).toBe(201);

    // Rule 2: checkout bugs deliver only to Slack
    expect(
      (
        await jsonReq(`/api/projects/${project.id}/triage-rules`, "POST", cookie, {
          name: "Slack only for checkout",
          conditions: [{ field: "url", operator: "contains", value: "/checkout" }],
          actions: {},
          delivery: { mode: "only", destinationIds: [slackDest.id] },
          stopOnMatch: true,
        })
      ).status,
    ).toBe(201);

    // 1) Suppressed report does not call deliverIssue
    const suppressedRes = await ingestReport(project.key, { kind: "feature" });
    if (suppressedRes.status !== 201) {
      throw new Error(`Ingest failed (${suppressedRes.status}): ${await suppressedRes.text()}`);
    }
    const { id: suppressedId } = (await suppressedRes.json()) as { id: string };
    await new Promise((r) => setTimeout(r, 20));
    expect(deliverSpy).not.toHaveBeenCalled();

    // Manual send still works (calls deliverIssue with force: true)
    const manualRes = await jsonReq(`/api/issues/${suppressedId}/deliveries`, "POST", cookie, {
      destinationId: ghDest.id,
    });
    expect(manualRes.status).toBe(200);
    expect(deliverSpy).toHaveBeenCalledTimes(1);
    expect(deliverSpy.mock.calls[0]?.[2]).toMatchObject({ force: true, destinationId: ghDest.id });

    deliverSpy.mockClear();

    // 2) Filtered report calls deliverIssue with allowedDestinationIds: [slackDest.id]
    const filteredRes = await ingestReport(project.key, { kind: "bug" });
    expect(filteredRes.status).toBe(201);
    await vi.waitFor(() => {
      expect(deliverSpy).toHaveBeenCalledTimes(1);
    });
    expect(deliverSpy.mock.calls[0]?.[2]).toEqual({ allowedDestinationIds: [slackDest.id] });
  });

  it("sends an automatic delivery only to the allowed destinations, and a manual one anywhere", async () => {
    const owner = await makeUser("owner@acme.test");
    const project = await makeProject(owner.id);
    const github = await makeDestination(project.id, (await makeConnection(owner.id)).id);
    const issue = await makeIssue(project.id);
    const gh = fakeGithub();

    for (const allowedDestinationIds of [[], ["deleted-destination"]]) {
      expect(await dispatchModule.deliverIssue(testDeps, issue.id, { allowedDestinationIds })).toEqual([]);
    }
    // The retry job finds nothing to pick up either.
    expect(await dispatchModule.deliverIssue(testDeps, issue.id, { scheduled: true })).toEqual([]);
    expect(await stored.deliveries(issue.id)).toEqual([]);
    expect(gh.issueCalls()).toHaveLength(0);

    const forced = await dispatchModule.deliverIssue(testDeps, issue.id, { force: true, allowedDestinationIds: [] });
    expect(forced).toMatchObject([{ destinationId: github.id, status: "sent" }]);
    expect(gh.issueCalls()).toHaveLength(1);

    const second = await makeIssue(project.id);
    const allowed = await dispatchModule.deliverIssue(testDeps, second.id, { allowedDestinationIds: [github.id] });
    expect(allowed).toMatchObject([{ destinationId: github.id, status: "sent" }]);
  });

  it("safely skips deleted assignees, tags, and destinations at ingest time without failing report creation", async () => {
    const owner = await makeUser("owner@acme.test");
    const tempMember = await makeUser("temp@acme.test");
    const team = await makeTeam(owner.id, "Acme");
    await addMember(team.id, tempMember.id, "member");
    const project = await makeTeamProject(team.id);
    const cookie = await authCookie(owner.id);

    const tag = (await (
      await jsonReq(`/api/projects/${project.id}/tags`, "POST", cookie, { name: "Temporary" })
    ).json()) as ProjectTag;

    expect(
      (
        await jsonReq(`/api/projects/${project.id}/triage-rules`, "POST", cookie, {
          name: "Stale targets",
          conditions: [{ field: "kind", operator: "is", value: "bug" }],
          actions: { assigneeId: tempMember.id, priority: "medium", tagIds: [tag.id] },
        })
      ).status,
    ).toBe(201);

    // Remove member from team and delete tag after saving rule
    const teams = requireModule(getStore(), "teams");
    await teams.removeMember(team.id, tempMember.id);
    await jsonReq(`/api/projects/${project.id}/tags/${tag.id}`, "DELETE", cookie);

    // Report ingest still succeeds, applies valid priority, and skips stale assignee & tag
    const res = await ingestReport(project.key);
    if (res.status !== 201) {
      throw new Error(`Ingest failed (${res.status}): ${await res.text()}`);
    }
    const { id } = (await res.json()) as { id: string };

    const issue = (await (await app.request(`/api/issues/${id}`, { headers: { cookie } })).json()) as Issue;
    expect(issue.priority).toBe("medium");
    expect(issue.assignee).toBeUndefined();
    expect(issue.tags ?? []).toEqual([]);
  });

  it("preserves default ingest and delivery behavior when a project has zero rules", async () => {
    const owner = await makeUser("owner@acme.test");
    const project = await makeProject(owner.id);
    const cookie = await authCookie(owner.id);

    const deliverSpy = vi.spyOn(dispatchModule, "deliverIssue").mockResolvedValue([]);

    const res = await ingestReport(project.key);
    if (res.status !== 201) {
      throw new Error(`Ingest failed (${res.status}): ${await res.text()}`);
    }
    const { id } = (await res.json()) as { id: string };
    await vi.waitFor(() => {
      expect(deliverSpy).toHaveBeenCalledTimes(1);
    });
    expect(deliverSpy.mock.calls[0]?.[2]).toBeUndefined();

    const issue = (await (await app.request(`/api/issues/${id}`, { headers: { cookie } })).json()) as Issue;
    expect(issue.priority).toBe("none");
    expect(issue.assignee).toBeUndefined();
  });
});
