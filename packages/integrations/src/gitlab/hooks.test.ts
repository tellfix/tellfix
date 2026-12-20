import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { createGitlabHook, deleteGitlabHook, updateGitlabHook, verifyGitlabToken } from "./hooks.ts";

const options = {
  projectId: 7,
  url: "https://app.tellfix.app/webhooks/gitlab/conn-1",
  secretToken: "hook-secret",
  confidentialIssues: false,
  token: "t",
};

describe("GitLab project hooks", () => {
  it("makes a hook for issue events only, with its secret token", async () => {
    const fetch = fakeFetch({ status: 201, body: { id: 99 } });
    expect(await createGitlabHook({ ...options, fetch })).toBe(99);
    const [call] = fetch.calls;
    expect(call).toMatchObject({ url: "https://gitlab.com/api/v4/projects/7/hooks", method: "POST" });
    expect(call?.body).toMatchObject({
      url: options.url,
      token: "hook-secret",
      issues_events: true,
      confidential_issues_events: false,
      push_events: false,
      enable_ssl_verification: true,
    });
  });

  it("sets a hook again, confidential issues included when asked", async () => {
    const fetch = fakeFetch({ status: 200, body: { id: 99 } });
    await updateGitlabHook({ ...options, confidentialIssues: true, hookId: 99, fetch });
    expect(fetch.calls[0]).toMatchObject({ url: "https://gitlab.com/api/v4/projects/7/hooks/99", method: "PUT" });
    expect(fetch.calls[0]?.body).toMatchObject({ confidential_issues_events: true });
  });

  it("removes a hook, and counts one already gone as removed", async () => {
    const fetch = fakeFetch(
      { status: 204 },
      { status: 404, body: { message: "404 Not found" } },
      { status: 403, body: { message: "403 Forbidden" } },
    );
    await deleteGitlabHook({ projectId: 7, hookId: 99, token: "t", fetch });
    await deleteGitlabHook({ projectId: 7, hookId: 99, token: "t", fetch });
    await expect(deleteGitlabHook({ projectId: 7, hookId: 99, token: "t", fetch })).rejects.toMatchObject({
      status: 403,
    });
    expect(fetch.calls[0]).toMatchObject({ url: "https://gitlab.com/api/v4/projects/7/hooks/99", method: "DELETE" });
  });
});

describe("verifyGitlabToken", () => {
  it("accepts the hook's token and nothing else", async () => {
    expect(await verifyGitlabToken("hook-secret", "hook-secret")).toBe(true);
    expect(await verifyGitlabToken("hook-secreT", "hook-secret")).toBe(false);
    expect(await verifyGitlabToken(undefined, "hook-secret")).toBe(false);
    expect(await verifyGitlabToken("", "")).toBe(false);
  });
});
