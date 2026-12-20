import { describe, expect, it } from "vitest";

import { createApi, type Api } from "./api.ts";
import { fakeFetch, issue, project, URL } from "./test/fake.ts";
import { groupOf, ReportsTree, reportLabel, statusChoices, type Node } from "./tree.ts";

function serving(projects: unknown, issues: unknown) {
  const fetch = fakeFetch((call) =>
    call.url.endsWith("/api/projects") ? { status: 200, body: projects } : { status: 200, body: issues },
  );
  const api = createApi({ url: URL, token: "tfx_tok", fetch, userAgent: "test" });
  return { fetch, tree: new ReportsTree(() => api) };
}

const labels = (nodes: Node[]) =>
  nodes.map((n) =>
    n.kind === "project"
      ? n.project.name
      : n.kind === "group"
        ? `${n.group} (${n.issues.length})`
        : n.kind === "report"
          ? n.issue.id
          : n.text,
  );

describe("the sidebar", () => {
  it("is empty when nobody is signed in, for the welcome view to show", async () => {
    expect(await new ReportsTree(() => null).children()).toEqual([]);
  });

  it("lists projects, opening the only one", async () => {
    const one = serving([project()], []);
    expect(await one.tree.children()).toEqual([{ kind: "project", project: project(), expanded: true }]);
    const two = serving([project(), project({ id: "prj_2", name: "Acme Admin" })], []);
    const nodes = await two.tree.children();
    expect(labels(nodes)).toEqual(["Acme Web", "Acme Admin"]);
    expect(nodes.every((n) => n.kind === "project" && !n.expanded)).toBe(true);
  });

  it("groups a project's reports New and Open, newest first as the API gives them, and leaves out what is done", async () => {
    const reports = [
      issue({ id: "a", status: "new" }),
      issue({ id: "b", status: "in_progress" }),
      issue({ id: "c", status: "resolved" }),
      issue({ id: "d", status: "open" }),
      issue({ id: "e", status: "new" }),
      issue({ id: "f", status: "closed", closeReason: "spam" }),
    ];
    const { tree } = serving([project()], reports);
    const [root] = await tree.children();
    const groups = await tree.children(root);
    expect(labels(groups)).toEqual(["new (2)", "open (2)"]);
    expect(labels(await tree.children(groups[0]))).toEqual(["a", "e"]);
    expect(labels(await tree.children(groups[1]))).toEqual(["b", "d"]);
  });

  it("says so when there is nothing to list", async () => {
    expect(labels(await serving([], []).tree.children())).toEqual(["No projects yet. Make one in the dashboard."]);
    const { tree } = serving([project()], [issue({ status: "resolved" })]);
    const [root] = await tree.children();
    expect(labels(await tree.children(root))).toEqual(["No new or open reports."]);
  });

  it("loads each list once until refreshed", async () => {
    const { fetch, tree } = serving([project()], [issue()]);
    const [root] = await tree.children();
    await tree.children(root);
    await tree.children();
    await tree.children(root);
    expect(fetch.calls).toHaveLength(2);
    tree.refreshProject("prj_1");
    await tree.children(root);
    expect(fetch.calls).toHaveLength(3);
    tree.refresh();
    await tree.children();
    expect(fetch.calls).toHaveLength(4);
  });

  it("shows a failure in place, and tries again next time", async () => {
    let fail = true;
    const fetch = fakeFetch(() =>
      fail ? { status: 500, body: { error: "Database is down" } } : { status: 200, body: [project()] },
    );
    const api: Api = createApi({ url: URL, token: "t", fetch, userAgent: "test" });
    const failures: unknown[] = [];
    const tree = new ReportsTree(
      () => api,
      (error) => void failures.push(error),
    );
    expect(await tree.children()).toEqual([{ kind: "message", text: "Database is down", error: true }]);
    expect(failures).toHaveLength(1);
    fail = false;
    expect(labels(await tree.children())).toEqual(["Acme Web"]);
  });
});

describe("a report's line", () => {
  it("is what the user said, on one line, with the page beside it", () => {
    const line = reportLabel(issue({ text: "  The total\nis wrong  ", status: "in_progress" }));
    expect(line.label).toBe("The total is wrong");
    expect(line.description).toBe("In progress · shop.example.com/checkout");
    expect(line.tooltip).toBe("Bug report · In progress · 2026-12-10\nThe total is wrong");
  });

  it("falls back to a transcript, then to the page", () => {
    expect(
      reportLabel(issue({ text: undefined, audio: { key: "k", mime: "audio/webm", transcript: "It froze" } })).label,
    ).toBe("It froze");
    expect(reportLabel(issue({ text: "" })).label).toBe("(no text) shop.example.com/checkout");
  });

  it("is cut to 80 characters", () => {
    expect(reportLabel(issue({ text: "x".repeat(200) })).label).toHaveLength(80);
  });
});

describe("statuses", () => {
  it("puts in progress and open together, and done reports nowhere", () => {
    expect(
      ["new", "open", "in_progress", "resolved", "closed"].map((status) => groupOf({ status: status as never })),
    ).toEqual(["new", "open", "open", null, null]);
  });

  it("offers every status but the current one, and closing always with a reason", () => {
    const fromNew = statusChoices({ status: "new" });
    expect(fromNew.map((c) => c.label)).toEqual([
      "Open",
      "In progress",
      "Resolved",
      "Closed: Won't fix",
      "Closed: Duplicate",
      "Closed: Can't reproduce",
      "Closed: Spam",
    ]);
    for (const choice of fromNew.filter((c) => c.patch.status === "closed"))
      expect(choice.patch.closeReason).toBeTruthy();
    expect(statusChoices({ status: "in_progress" }).map((c) => c.label)).not.toContain("In progress");
    expect(statusChoices({ status: "closed", closeReason: "spam" }).map((c) => c.label)).not.toContain("Closed: Spam");
  });
});
