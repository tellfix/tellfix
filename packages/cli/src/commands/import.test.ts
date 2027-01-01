import type { ImportItem, ImportOutcome, Project } from "@tellfix/shared";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { EXIT } from "../errors.ts";
import { run } from "../run.ts";
import { fakeIo, loggedIn, type Answer, type Call } from "../test/fake-io.ts";

const P1 = "11111111-1111-4111-8111-111111111111";
const fixture = (name: string) => readFileSync(new URL(`../test/fixtures/${name}`, import.meta.url), "utf8");

const PROJECT: Project = {
  id: P1,
  name: "Acme Web",
  key: "pk_acme",
  allowedOrigins: [],
  allowedApps: [],
  aiKey: false,
  emailCapture: "off",
  nameCapture: false,
  sendReceiptEmail: false,
  sendResolutionEmail: false,
  replyToEmail: null,
  showFixedNotice: false,
  resolutionMessage: null,
  teamAlertEmails: [],
  portalEnabled: false,
  portalSlug: null,
  portalShowDeclined: false,
  portalAllowSubmissions: false,
  portalAllowComments: false,
  team: { id: "t1", name: "Acme", role: "owner" },
  createdAt: "2026-11-01T09:00:00.000Z",
  issueCount: 0,
};

/** A Tellfix that imports like the real one: once per (source, id), and
 *  fails an item without text. */
function importer(seen = new Set<string>()) {
  return (call: Call): Answer => {
    if (call.path === "/api/projects") return { status: 200, body: [PROJECT] };
    if (call.method === "POST" && call.path === `/api/projects/${P1}/issues/import`) {
      const { items } = call.body as { items: ImportItem[] };
      if (items.length > 100) return { status: 400, body: { error: "too many" } };
      const results: ImportOutcome[] = items.map((item, index) => {
        const named = { index, source: item.source, originalId: item.originalId };
        if (!item.title && !item.text) return { ...named, status: "failed", error: "needs a title or a text" };
        const k = `${item.source}:${item.originalId}`;
        const status = seen.has(k) ? "skipped" : "created";
        seen.add(k);
        return { ...named, status, id: `id-${k}` };
      });
      const n = (s: string) => results.filter((r) => r.status === s).length;
      return { status: 200, body: { created: n("created"), skipped: n("skipped"), failed: n("failed"), results } };
    }
    return { status: 404, body: { error: "Not found" } };
  };
}

function withFile(io: ReturnType<typeof fakeIo>, name: string, text: string) {
  io.disk.set(`/work/shop/${name}`, text);
  return io;
}

describe("issue import", () => {
  it("shows what a dry run would import, without logging in or asking the server", async () => {
    const io = withFile(fakeIo(importer()), "tasks.csv", fixture("bugherd-tasks.csv"));
    expect(await run(["issue", "import", "tasks.csv", "--dry-run"], io)).toBe(EXIT.ok);
    expect(io.calls).toEqual([]);
    expect(io.stdout[0]).toBe("4 reports to import from bugherd");
    expect(io.stdout.join("\n")).toContain("101");
    expect(io.stderr).toContain("Kept as details: Tags, Assigned To, Site, Resolution");
    expect(io.stderr).toContain("1 row has an unreadable date (use YYYY-MM-DD; original kept as a detail).");
    expect(io.stderr).toContain("  row 6: no id");
    expect(io.stderr.at(-1)).toBe("Dry run: nothing was imported.");
  });

  it("prints a dry run's items as JSON", async () => {
    const io = withFile(fakeIo(), "issues.csv", fixture("markerio-issues.csv"));
    expect(await run(["issue", "import", "issues.csv", "--dry-run", "--json"], io)).toBe(EXIT.ok);
    const out = JSON.parse(io.stdout.join("\n")) as { format: string; items: ImportItem[] };
    expect(out.format).toBe("markerio");
    expect(out.items).toHaveLength(5);
  });

  it("imports, and a second run skips what is there; delivery only when asked", async () => {
    const seen = new Set<string>();
    const io = loggedIn(withFile(fakeIo(importer(seen)), "issues.csv", fixture("markerio-issues.csv")));
    expect(await run(["issue", "import", "issues.csv"], io)).toBe(EXIT.ok);
    expect(io.stdout).toEqual(["Imported 5, skipped 0 already there, 0 failed."]);
    const post = io.calls.find((c) => c.method === "POST");
    expect(post?.body).toMatchObject({ items: expect.any(Array) });
    expect(post?.body).not.toHaveProperty("deliver");

    const again = loggedIn(withFile(fakeIo(importer(seen)), "issues.csv", fixture("markerio-issues.csv")));
    expect(await run(["issue", "import", "issues.csv", "--deliver"], again)).toBe(EXIT.ok);
    expect(again.stdout).toEqual(["Imported 0, skipped 5 already there, 0 failed."]);
    expect(again.calls.find((c) => c.method === "POST")?.body).toMatchObject({ deliver: true });
  });

  it("sends a long file in batches of 100, numbering results across the file", async () => {
    const items = Array.from({ length: 250 }, (_, i) => ({ originalId: String(i), text: `report ${i}` }));
    const io = loggedIn(withFile(fakeIo(importer()), "all.json", JSON.stringify({ source: "jira", items })));
    expect(await run(["issue", "import", "all.json", "--json"], io)).toBe(EXIT.ok);
    const posts = io.calls.filter((c) => c.method === "POST");
    expect(posts.map((c) => (c.body as { items: unknown[] }).items.length)).toEqual([100, 100, 50]);
    const out = JSON.parse(io.stdout.join("\n")) as { created: number; results: ImportOutcome[] };
    expect(out.created).toBe(250);
    expect(out.results.at(-1)).toMatchObject({ index: 249, originalId: "249" });
  });

  it("exits 1 naming each report that didn't go in, after importing the rest", async () => {
    const io = loggedIn(withFile(fakeIo(importer()), "tasks.csv", fixture("bugherd-tasks.csv")));
    expect(await run(["issue", "import", "tasks.csv"], io)).toBe(EXIT.failure);
    expect(io.stdout).toEqual(["Imported 4, skipped 0 already there, 2 failed."]);
    expect(io.stderr).toContain("  row 7: 105: no title or description");
    expect(io.stderr.join("\n")).toContain("2 reports could not be imported");
  });

  it("reports the server's per-item failures", async () => {
    const json = JSON.stringify({
      source: "jira",
      items: [
        { originalId: "1", priority: "high" },
        { originalId: "2", text: "ok" },
      ],
    });
    const io = loggedIn(withFile(fakeIo(importer()), "r.json", json));
    expect(await run(["issue", "import", "r.json"], io)).toBe(EXIT.failure);
    expect(io.stderr).toContain("  1: needs a title or a text");
  });

  it("is a usage error for a missing file, an unknown format, or a CSV it can't place", async () => {
    const missing = fakeIo();
    expect(await run(["issue", "import", "nope.csv"], missing)).toBe(EXIT.usage);
    expect(missing.stderr[0]).toContain("No file at /work/shop/nope.csv");

    const format = withFile(fakeIo(), "x.csv", "a\n1\n");
    expect(await run(["issue", "import", "x.csv", "--from", "trello"], format)).toBe(EXIT.usage);

    const unknown = withFile(fakeIo(), "x.csv", "Key,Summary\n1,a\n");
    expect(await run(["issue", "import", "x.csv", "--dry-run"], unknown)).toBe(EXIT.usage);
    expect(unknown.stderr[0]).toContain("--from bugherd");
    expect(unknown.calls).toEqual([]);
  });
});
