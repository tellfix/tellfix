import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { renderTicket, type Ticket } from "../ticket.ts";
import { LinearApiError } from "./client.ts";
import { createLinearIssueComment, firstStateOf, getLinearIssue, linearIssues, setLinearIssueState } from "./issues.ts";

const ticket: Ticket = {
  id: "iss_1",
  createdAt: "2026-10-11T09:30:00.000Z",
  text: "Save does nothing",
  metadata: {
    url: "https://app.example.com/",
    title: "Example",
    viewport: { width: 800, height: 600 },
    devicePixelRatio: 1,
    userAgent: "UA",
    language: "en",
    timezone: "UTC",
    consoleErrors: ["TypeError: x is undefined"],
  },
  links: { dashboard: "https://app.tellfix.app/i/1", screenshot: "https://files.tellfix.app/s.png" },
};

const ISSUE_ID = "5f6c8e2a-1111-4c2b-9d3e-0a1b2c3d4e5f";
const created = {
  status: 200,
  body: {
    data: {
      issueCreate: {
        success: true,
        issue: { id: ISSUE_ID, identifier: "ENG-42", url: "https://linear.app/acme/issue/ENG-42/save-does-nothing" },
      },
    },
  },
};

type Input = { input: Record<string, unknown> };

describe("linearIssues", () => {
  it("files the same title and Markdown body as every ticket-shaped destination", async () => {
    const fetch = fakeFetch(created);
    const dest = linearIssues({ teamId: "team-1", token: "lin_oauth_tok", labelIds: ["lab-bug"], fetch });

    const result = await dest.deliver(ticket);

    expect(dest.kind).toBe("linear");
    expect(result).toEqual({
      ok: true,
      externalId: ISSUE_ID,
      url: "https://linear.app/acme/issue/ENG-42/save-does-nothing",
    });
    const call = fetch.calls[0]!;
    expect(call.url).toBe("https://api.linear.app/graphql");
    expect(call.method).toBe("POST");
    expect(call.headers.authorization).toBe("Bearer lin_oauth_tok");
    const { title, body } = renderTicket(ticket);
    const { variables, query } = call.body as { variables: Input; query: string };
    expect(query).toContain("issueCreate");
    expect(variables.input).toEqual({ teamId: "team-1", title, description: body, labelIds: ["lab-bug"] });
    expect(body).toContain("[Open in Tellfix]");
    expect(body).toContain("TypeError: x is undefined");
  });

  it("files a feature request with its own labels and state, in the project", async () => {
    const fetch = fakeFetch(created, created);
    const dest = linearIssues({
      teamId: "team-1",
      projectId: "proj-1",
      labelIds: ["lab-bug"],
      stateId: "st-triage",
      feature: { labelIds: ["lab-feature"], stateId: "st-backlog" },
      token: "t",
      fetch,
    });
    await dest.deliver({ ...ticket, kind: "feature" });
    await dest.deliver(ticket);
    expect((fetch.calls[0]!.body as { variables: Input }).variables.input).toMatchObject({
      projectId: "proj-1",
      labelIds: ["lab-feature"],
      stateId: "st-backlog",
    });
    expect((fetch.calls[1]!.body as { variables: Input }).variables.input).toMatchObject({
      projectId: "proj-1",
      labelIds: ["lab-bug"],
      stateId: "st-triage",
    });
  });

  it("leaves out labels and state when none are set", async () => {
    const fetch = fakeFetch(created);
    await linearIssues({ teamId: "team-1", token: "t", feature: { labelIds: [] }, fetch }).deliver({
      ...ticket,
      kind: "feature",
    });
    const input = (fetch.calls[0]!.body as { variables: Input }).variables.input;
    expect(input).not.toHaveProperty("labelIds");
    expect(input).not.toHaveProperty("stateId");
    expect(input).not.toHaveProperty("projectId");
  });

  it("says why Linear refused, with a status the caller can act on", async () => {
    const authError = {
      status: 400,
      body: {
        errors: [
          {
            message: "Authentication required, not authenticated",
            extensions: { code: "AUTHENTICATION_ERROR", userPresentableMessage: "You need to authenticate." },
          },
        ],
      },
    };
    const invalid = {
      status: 200,
      body: { data: null, errors: [{ message: "Argument Validation Error", extensions: { code: "INVALID_INPUT" } }] },
    };
    const limited = {
      status: 429,
      body: { errors: [{ message: "Rate limit exceeded", extensions: { code: "RATELIMITED" } }] },
    };
    const fetch = fakeFetch(authError, invalid, limited, new TypeError("network down"));
    const dest = linearIssues({ teamId: "team-1", token: "t", fetch });

    expect(await dest.deliver(ticket)).toEqual({ ok: false, status: 401, error: "You need to authenticate." });
    expect(await dest.deliver(ticket)).toEqual({ ok: false, status: 400, error: "Argument Validation Error" });
    expect(await dest.deliver(ticket)).toEqual({ ok: false, status: 429, error: "Rate limit exceeded" });
    expect(await dest.deliver(ticket)).toEqual({ ok: false, status: 502, error: "Couldn't reach Linear; try again" });
  });

  it("keeps the status of a token that can't be refreshed", async () => {
    const fetch = fakeFetch();
    const dest = linearIssues({
      teamId: "team-1",
      token: () => {
        throw new LinearApiError(401, "Linear no longer accepts the refresh token", "invalid_grant");
      },
      fetch,
    });
    expect(await dest.deliver(ticket)).toEqual({
      ok: false,
      status: 401,
      error: "token: Linear no longer accepts the refresh token",
    });
    expect(fetch.calls).toHaveLength(0);
  });

  it("fails a create Linear didn't confirm", async () => {
    const fetch = fakeFetch({ status: 200, body: { data: { issueCreate: { success: false, issue: null } } } });
    expect(await linearIssues({ teamId: "team-1", token: "t", fetch }).deliver(ticket)).toEqual({
      ok: false,
      error: "Linear returned an unexpected issue body",
    });
  });
});

const states = {
  nodes: [
    { id: "st-done", name: "Done", type: "completed", position: 0 },
    { id: "st-cancel", name: "Canceled", type: "canceled", position: 0 },
    { id: "st-dup", name: "Duplicate", type: "canceled", position: 1 },
    { id: "st-todo", name: "Todo", type: "unstarted", position: 1 },
    { id: "st-backlog", name: "Backlog", type: "backlog", position: 0 },
    { id: "st-weird", name: "Odd", type: "something-new", position: 0 },
  ],
};

describe("getLinearIssue", () => {
  it("reads the issue's state and its team's states, in Linear's order", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: {
        data: {
          issue: {
            id: ISSUE_ID,
            identifier: "ENG-42",
            url: "https://linear.app/acme/issue/ENG-42/x",
            state: { id: "st-done", name: "Done", type: "completed" },
            team: { id: "team-2", states },
          },
        },
      },
    });
    const now = await getLinearIssue({ issueId: ISSUE_ID, token: "t", fetch });
    expect(now.state).toEqual({ id: "st-done", name: "Done", type: "completed" });
    expect(now.teamStates.map((s) => s.id)).toEqual(["st-backlog", "st-todo", "st-done", "st-cancel", "st-dup"]);
    expect((fetch.calls[0]!.body as { variables: unknown }).variables).toEqual({ id: ISSUE_ID });
  });

  it("throws a 404 for an issue that isn't there", async () => {
    const fetch = fakeFetch({ status: 200, body: { data: { issue: null } } });
    await expect(getLinearIssue({ issueId: "x", token: "t", fetch })).rejects.toMatchObject({ status: 404 });
  });
});

describe("setLinearIssueState", () => {
  it("moves the issue", async () => {
    const fetch = fakeFetch({ status: 200, body: { data: { issueUpdate: { success: true } } } });
    await setLinearIssueState({ issueId: ISSUE_ID, stateId: "st-done", token: "t", fetch });
    expect((fetch.calls[0]!.body as { variables: unknown }).variables).toEqual({ id: ISSUE_ID, stateId: "st-done" });
  });

  it("throws when Linear doesn't", async () => {
    const fetch = fakeFetch({ status: 200, body: { data: { issueUpdate: { success: false } } } });
    await expect(setLinearIssueState({ issueId: ISSUE_ID, stateId: "s", token: "t", fetch })).rejects.toBeInstanceOf(
      LinearApiError,
    );
  });
});

describe("firstStateOf", () => {
  const list = [
    { id: "a", name: "Todo", type: "unstarted" as const },
    { id: "b", name: "Canceled", type: "canceled" as const },
    { id: "c", name: "Duplicate", type: "canceled" as const },
  ];
  it("picks the first state of the first type the team has", () => {
    expect(firstStateOf(list, ["canceled"])?.id).toBe("b");
    expect(firstStateOf(list, ["backlog", "unstarted"])?.id).toBe("a");
    expect(firstStateOf(list, ["completed"])).toBeUndefined();
  });
});

describe("createLinearIssueComment", () => {
  it("posts a comment and returns its id", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { data: { commentCreate: { success: true, comment: { id: "cmt-1" } } } },
    });
    expect(await createLinearIssueComment({ issueId: ISSUE_ID, body: "Shipped", token: "t", fetch })).toEqual({
      id: "cmt-1",
    });
    expect((fetch.calls[0]!.body as { variables: unknown }).variables).toEqual({
      input: { issueId: ISSUE_ID, body: "Shipped" },
    });
  });

  it("throws when Linear refuses", async () => {
    const fetch = fakeFetch({ status: 200, body: { data: { commentCreate: { success: false, comment: null } } } });
    await expect(
      createLinearIssueComment({ issueId: ISSUE_ID, body: "Shipped", token: "t", fetch }),
    ).rejects.toBeInstanceOf(LinearApiError);
  });
});
