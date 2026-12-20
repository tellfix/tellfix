import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { gitlab, projectOf } from "./catalog.ts";

const project = {
  id: 7,
  name_with_namespace: "Acme / Web",
  path_with_namespace: "acme/web",
  web_url: "https://gitlab.com/acme/web",
  permissions: { project_access: { access_level: 30 }, group_access: { access_level: 40 } },
};

describe("gitlab catalog", () => {
  it("reads who the token belongs to", async () => {
    const fetch = fakeFetch({ status: 200, body: { id: 12, username: "ana", name: "Ana" } });
    expect(await gitlab({ token: "t", fetch }).user()).toEqual({ id: 12, username: "ana" });
    expect(fetch.calls[0]?.url).toBe("https://gitlab.com/api/v4/user");
  });

  it("reads a pasted token's scopes, or null where the server can't say", async () => {
    const fetch = fakeFetch(
      { status: 200, body: { scopes: ["api", "read_user"] } },
      { status: 404, body: { message: "404 Not Found" } },
    );
    const catalog = gitlab({ token: "t", fetch });
    expect(await catalog.tokenScopes()).toEqual(["api", "read_user"]);
    expect(await catalog.tokenScopes()).toBeNull();
    expect(fetch.calls[0]?.url).toBe("https://gitlab.com/api/v4/personal_access_tokens/self");
  });

  it("lists projects the user can file into, with their role, searching when asked", async () => {
    const fetch = fakeFetch({ status: 200, body: [project, { id: "bad" }] });
    const projects = await gitlab({ token: "t", baseUrl: "https://git.acme.com", fetch }).projects(" web ");
    expect(projects).toEqual([
      {
        id: 7,
        name: "Acme / Web",
        pathWithNamespace: "acme/web",
        webUrl: "https://gitlab.com/acme/web",
        accessLevel: 40,
      },
    ]);
    const url = new URL(fetch.calls[0]!.url);
    expect(url.origin + url.pathname).toBe("https://git.acme.com/api/v4/projects");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      membership: "true",
      min_access_level: "30",
      archived: "false",
      search: "web",
    });
  });

  it("reads one project, and throws GitLab's 404", async () => {
    const fetch = fakeFetch(
      { status: 200, body: project },
      { status: 404, body: { message: "404 Project Not Found" } },
    );
    const catalog = gitlab({ token: "t", fetch });
    expect((await catalog.project(7)).pathWithNamespace).toBe("acme/web");
    await expect(catalog.project(8)).rejects.toMatchObject({ status: 404 });
  });
});

describe("projectOf", () => {
  it("takes the higher of the project and group roles, and 0 when GitLab gives neither", () => {
    expect(
      projectOf({ ...project, permissions: { project_access: { access_level: 50 }, group_access: null } })?.accessLevel,
    ).toBe(50);
    expect(projectOf({ ...project, permissions: undefined })?.accessLevel).toBe(0);
  });
});
