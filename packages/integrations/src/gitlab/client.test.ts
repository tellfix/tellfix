import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { GitlabApiError, gitlabErrorMessage, gitlabRequest, projectRef } from "./client.ts";

describe("gitlabRequest", () => {
  it("calls /api/v4 under the server's address with the token as a Bearer token", async () => {
    const fetch = fakeFetch({ status: 200, body: { id: 1 } });
    const body = await gitlabRequest({
      method: "GET",
      baseUrl: "https://git.acme.com/gl",
      path: "/user",
      token: "glpat-x",
      fetch,
    });
    expect(body).toEqual({ id: 1 });
    expect(fetch.calls[0]).toMatchObject({
      url: "https://git.acme.com/gl/api/v4/user",
      method: "GET",
      headers: { authorization: "Bearer glpat-x", accept: "application/json" },
    });
  });

  it("throws GitLab's status and reason", async () => {
    const fetch = fakeFetch({ status: 403, body: { message: "403 Forbidden" } });
    const err = await gitlabRequest({
      method: "GET",
      baseUrl: "https://gitlab.com",
      path: "/x",
      token: "t",
      fetch,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitlabApiError);
    expect(err).toMatchObject({ status: 403, message: "403 Forbidden" });
  });

  it("reports a server it can't reach as a 502", async () => {
    const fetch = fakeFetch(new TypeError("fetch failed"));
    await expect(
      gitlabRequest({ method: "GET", baseUrl: "https://gitlab.com", path: "/x", token: "t", fetch }),
    ).rejects.toMatchObject({
      status: 502,
      message: "Couldn't reach GitLab; try again",
    });
  });
});

describe("gitlabErrorMessage", () => {
  it("reads each shape GitLab answers with", () => {
    expect(
      gitlabErrorMessage(400, { message: { title: ["can't be blank"], labels: ["is invalid", "too long"] } }),
    ).toBe("title can't be blank; labels is invalid, too long");
    expect(gitlabErrorMessage(401, { error: "invalid_token", error_description: "Token was revoked" })).toBe(
      "Token was revoked",
    );
    expect(gitlabErrorMessage(500, "<html>")).toBe("GitLab responded 500");
  });
});

describe("projectRef", () => {
  it("escapes a project's full path, slashes too", () => {
    expect(projectRef("acme/web app")).toBe("acme%2Fweb%20app");
    expect(projectRef(42)).toBe("42");
  });
});
