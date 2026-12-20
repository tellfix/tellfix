import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { linear } from "./catalog.ts";

describe("linear catalog", () => {
  it("names the workspace", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { data: { organization: { id: "org-1", name: "Acme", urlKey: "acme" } } },
    });
    expect(await linear({ token: "t", fetch }).organization()).toEqual({ id: "org-1", name: "Acme", urlKey: "acme" });
    expect(fetch.calls[0]!.headers.authorization).toBe("Bearer t");
  });

  it("lists every team, page by page, by name", async () => {
    const fetch = fakeFetch(
      {
        status: 200,
        body: {
          data: {
            teams: { nodes: [{ id: "t2", name: "Web", key: "WEB" }], pageInfo: { hasNextPage: true, endCursor: "c1" } },
          },
        },
      },
      {
        status: 200,
        body: { data: { teams: { nodes: [{ id: "t1", name: "Api", key: "API" }], pageInfo: { hasNextPage: false } } } },
      },
    );
    expect(await linear({ token: "t", fetch }).teams()).toEqual([
      { id: "t1", name: "Api", key: "API" },
      { id: "t2", name: "Web", key: "WEB" },
    ]);
    expect((fetch.calls[1]!.body as { variables: unknown }).variables).toEqual({ after: "c1" });
  });

  it("reads a team's states, its labels (the workspace's among them, once), and its open projects", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: {
        data: {
          team: {
            id: "t1",
            name: "Web",
            key: "WEB",
            states: {
              nodes: [
                { id: "s3", name: "Done", type: "completed", position: 3 },
                { id: "s1", name: "Triage", type: "triage", position: 0 },
                { id: "s2", name: "Todo", type: "unstarted", position: 1 },
              ],
            },
            // As Linear lists them: the team's own and the workspace's, which have no team.
            labels: {
              nodes: [
                { id: "l2", name: "Feature", isGroup: false, team: null },
                { id: "l1", name: "Bug", isGroup: false, team: { id: "t1" } },
                { id: "lg", name: "Area", isGroup: true, team: { id: "t1" } },
              ],
            },
            projects: {
              nodes: [
                { id: "p1", name: "Launch", completedAt: null, canceledAt: null },
                { id: "p2", name: "Old", completedAt: "2026-01-01T00:00:00.000Z", canceledAt: null },
              ],
            },
          },
        },
      },
    });
    expect(await linear({ token: "t", fetch }).team("t1")).toEqual({
      id: "t1",
      name: "Web",
      key: "WEB",
      states: [
        { id: "s1", name: "Triage", type: "triage" },
        { id: "s2", name: "Todo", type: "unstarted" },
        { id: "s3", name: "Done", type: "completed" },
      ],
      labels: [
        { id: "l1", name: "Bug", teamId: "t1" },
        { id: "l2", name: "Feature" },
      ],
      projects: [{ id: "p1", name: "Launch" }],
    });
  });

  it("throws a 404 for a team it can't see", async () => {
    const fetch = fakeFetch({ status: 200, body: { data: null, errors: [{ message: "Entity not found: Team" }] } });
    await expect(linear({ token: "t", fetch }).team("nope")).rejects.toMatchObject({ status: 404 });
  });
});
