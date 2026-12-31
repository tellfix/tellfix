import type { ProjectAnalytics } from "@tellfix/shared";
import { describe, expect, it } from "vitest";

import { app } from "../src/app.ts";
import { getStore } from "../src/store/index.ts";
import { authCookie, makeIssue, makeProject, makeUser, REPORT_METADATA } from "./helpers.ts";

describe("GET /api/projects/:id/analytics", () => {
  it("enforces authentication and project membership", async () => {
    const owner = await makeUser();
    const outsider = await makeUser();
    const project = await makeProject(owner.id);

    const unauth = await app.request(`/api/projects/${project.id}/analytics`);
    expect(unauth.status).toBe(401);

    const forbidden = await app.request(`/api/projects/${project.id}/analytics`, {
      headers: { cookie: await authCookie(outsider.id) },
    });
    expect(forbidden.status).toBe(404);
  });

  it("validates range and kind query parameters", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    const cookie = await authCookie(me.id);

    const badRange = await app.request(`/api/projects/${project.id}/analytics?range=99d`, { headers: { cookie } });
    expect(badRange.status).toBe(400);

    const badKind = await app.request(`/api/projects/${project.id}/analytics?kind=other`, { headers: { cookie } });
    expect(badKind.status).toBe(400);
  });

  it("returns rollups with normalized URLs, tags, and enriched assignee profiles", async () => {
    const me = await makeUser("lead@example.com");
    const project = await makeProject(me.id);
    const cookie = await authCookie(me.id);
    const store = getStore();

    const tag = await store.collaboration!.createTag({
      projectId: project.id,
      name: "Checkout",
      slug: "checkout",
      description: null,
    });
    const issue = await makeIssue(project.id, {
      priority: "urgent",
      metadata: {
        ...REPORT_METADATA,
        url: "https://shop.example.com/checkout?session_token=secret123#summary",
      },
    });
    await store.triage!.apply([issue.id], { assigneeId: me.id, status: "resolved" }, me.id);
    await store.collaboration!.setIssueTags(issue.id, [tag.id], me.id);

    const res = await app.request(`/api/projects/${project.id}/analytics?range=30d`, {
      headers: { cookie },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ProjectAnalytics;

    expect(body.range).toBe("30d");
    expect(body.granularity).toBe("day");
    expect(body.kpis.totalFeedback.value).toBe(1);
    expect(body.kpis.requiringAction.value).toBe(0);
    expect(body.kpis.resolutionRate.value).toBe(100);
    expect(body.breakdowns.topPages).toEqual([{ path: "https://shop.example.com/checkout", count: 1 }]);
    expect(body.breakdowns.byTag).toEqual([{ tagId: tag.id, name: "Checkout", slug: "checkout", count: 1 }]);
    expect(body.breakdowns.byAssignee).toEqual([
      { assigneeId: me.id, name: "Test", email: "lead@example.com", count: 1 },
    ]);
  });

  it("returns a clean zeroed response for empty projects", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    const res = await app.request(`/api/projects/${project.id}/analytics`, {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ProjectAnalytics;
    expect(body.range).toBe("30d");
    expect(body.kpis.totalFeedback.value).toBe(0);
    expect(body.kpis.medianResolutionMs.value).toBeNull();
    expect(body.kpis.resolutionRate.value).toBeNull();
    expect(body.series.length).toBeGreaterThan(0);
  });
});
