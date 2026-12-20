import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Issue } from "@tellfix/shared";
import { afterEach, describe, expect, it } from "vitest";

// A CI runner has never seen Tellfix: `npx @tellfix/cli` is all that installs
// it, nobody has logged in, and there is no config directory. A workflow sets
// TELLFIX_TOKEN and runs `issue view`. This runs the real entry point that
// way, as its own process, against a server of its own.

const BIN = fileURLToPath(new URL("./bin.ts", import.meta.url));
const ID = "0b9f3c1e-7d1a-4c0e-9f43-0f3a2b1c4d5e";
const ISSUE: Issue = {
  id: ID,
  projectId: "11111111-1111-4111-8111-111111111111",
  createdAt: "2026-11-30T14:05:00.000Z",
  status: "new",
  priority: "none",
  kind: "bug",
  text: "Checkout button overlaps the total",
  metadata: {
    url: "https://acme.test/checkout",
    title: "Checkout",
    viewport: { width: 1280, height: 800 },
    devicePixelRatio: 2,
    userAgent: "Mozilla/5.0 Chrome/141",
    language: "en-GB",
    timezone: "Europe/London",
    consoleErrors: ["TypeError: total is undefined"],
  },
};

/** A Tellfix that knows one report, its screenshot and one token. */
function tellfix(): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    const ok = req.headers.authorization === "Bearer tfx_ci";
    if (ok && req.url === "/files/screenshot.png") {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(Buffer.from("PNG"));
      return;
    }
    const found = ok && req.url === `/api/issues/${ID}`;
    const screenshot = { key: `${ID}/screenshot.png`, url: `http://${req.headers.host}/files/screenshot.png` };
    res.writeHead(found ? 200 : ok ? 404 : 401, { "content-type": "application/json" });
    res.end(JSON.stringify(found ? { ...ISSUE, screenshot } : { error: ok ? "Not found" : "Unauthorized" }));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({ server, url: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}` });
    });
  });
}

function run(
  args: string[],
  cwd: string,
  env: Record<string, string>,
): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    // Nothing of this machine's environment but where to find programs.
    const child = spawn(process.execPath, [BIN, ...args], { cwd, env: { PATH: process.env.PATH ?? "", ...env } });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

describe("on a clean runner", () => {
  let dir = "";
  let server: Server | undefined;
  afterEach(async () => {
    server?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("issue view works with TELLFIX_TOKEN alone: no login, no config directory, and none left behind", async () => {
    dir = await mkdtemp(join(tmpdir(), "tellfix-runner-"));
    const home = join(dir, "home");
    const work = join(dir, "work");
    await Promise.all([home, work].map((path) => mkdir(path)));
    const started = await tellfix();
    ({ server } = started);
    const env = {
      HOME: home,
      USERPROFILE: home,
      APPDATA: join(home, "AppData"),
      TELLFIX_URL: started.url,
      TELLFIX_TOKEN: "tfx_ci",
    };

    const viewed = await run(["issue", "view", ID], work, env);

    expect(viewed.err).toBe("");
    expect(viewed.code).toBe(0);
    expect(viewed.out).toContain("Checkout button overlaps the total");
    expect(viewed.out).toContain("TypeError: total is undefined");
    // The report and its files are saved where it ran, and kept out of git.
    const saved = join(work, ".tellfix", "issues");
    expect(await readFile(join(saved, ID, "report.txt"), "utf8")).toContain("Checkout button overlaps the total");
    expect(await readFile(join(saved, ID, "screenshot.png"), "utf8")).toBe("PNG");
    expect(await readFile(join(saved, ".gitignore"), "utf8")).toContain("*");
    // The status a workflow reads before it starts an agent.
    const json = await run(["issue", "view", ID, "--links", "--json"], work, env);
    expect((JSON.parse(json.out) as Issue).status).toBe("new");
    // No config directory was made: nothing of Tellfix's is in the home folder.
    const inHome = await readdir(home, { recursive: true });
    expect(inHome.filter((path) => /tellfix|credentials/i.test(path))).toEqual([]);

    // Without the token it says what to set, and exits 4.
    const { TELLFIX_TOKEN: _, ...loggedOut } = env;
    const refused = await run(["issue", "view", ID], work, loggedOut);
    expect(refused.code).toBe(4);
    expect(refused.err).toContain("TELLFIX_TOKEN");
  });

  it("is installed by npx as it is: a bin, no install script and nothing else to fetch", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      bin: Record<string, string>;
      files: string[];
      scripts: Record<string, string>;
      dependencies?: Record<string, string>;
      engines: { node: string };
    };
    expect(pkg.bin).toEqual({ tellfix: "./dist/bin.js" });
    expect(pkg.files).toContain("dist");
    for (const hook of ["preinstall", "install", "postinstall", "prepare"])
      expect(pkg.scripts, hook).not.toHaveProperty(hook);
    expect(pkg.dependencies ?? {}).toEqual({});
    // GitHub's runners have Node 20 or later; the first line is what lets npx run the file.
    expect(pkg.engines.node).toBe(">=20");
    expect(readFileSync(BIN, "utf8").startsWith("#!/usr/bin/env node\n")).toBe(true);
  });
});
