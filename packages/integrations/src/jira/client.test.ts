import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { jiraCall, jiraErrorMessage, jiraRequest, jiraUrl, JiraApiError } from "./client.ts";

describe("jira client", () => {
  it("builds REST v3 addresses on the API gateway, per site", () => {
    expect(jiraUrl(undefined, "c/1", "issue/WEB-1", { fields: "status", skip: undefined })).toBe(
      "https://api.atlassian.com/ex/jira/c%2F1/rest/api/3/issue/WEB-1?fields=status",
    );
    expect(jiraUrl("http://localhost:8792", "c1", "project/search")).toBe(
      "http://localhost:8792/ex/jira/c1/rest/api/3/project/search",
    );
  });

  it("says what Jira said: messages, then per-field errors, then OAuth's description", () => {
    expect(jiraErrorMessage(400, { errorMessages: ["Bad."], errors: { summary: "Too long." } })).toBe(
      "Bad. summary: Too long.",
    );
    expect(jiraErrorMessage(403, { error: "invalid_grant", error_description: "Expired." })).toBe("Expired.");
    expect(jiraErrorMessage(401, null)).toBe("Jira rejected the token");
    expect(jiraErrorMessage(500, "oops")).toBe("Jira responded 500");
  });

  it("resolves the token at call time and sends JSON", async () => {
    const fetch = fakeFetch({ status: 200, body: { ok: 1 } });
    const res = await jiraRequest({
      method: "POST",
      url: "https://x/y",
      token: async () => "fresh",
      body: { a: 1 },
      fetch,
    });
    expect(res).toEqual({ status: 200, body: { ok: 1 } });
    expect(fetch.calls[0]).toMatchObject({
      headers: { authorization: "Bearer fresh", "content-type": "application/json" },
      body: { a: 1 },
    });
  });

  it("throws JiraApiError for a status it wasn't told to take", async () => {
    const fetch = fakeFetch({ status: 429, body: {} });
    const err = await jiraCall({ method: "GET", url: "https://x/y", token: "t", fetch }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JiraApiError);
    expect(err).toMatchObject({ status: 429, message: "Jira is throttling requests; try again later" });
  });
});
