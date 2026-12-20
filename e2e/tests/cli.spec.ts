import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { expect, test } from "@playwright/test";

import { API_URL, FAKE_ADO_URL } from "../env.ts";
import { person, signIn } from "./people.ts";

// The CLI as a user gets it, end to end. This machine's standalone binary is
// built the way a release builds it (packages/cli/scripts/binaries.ts) and
// served the way tellfix.app/cli serves it. Then the real install.sh
// (packages/cli/install/install.sh) downloads it, checks it and installs it. The
// installed `tellfix` runs every command against the real backend, with the
// output and exit codes scripts and agents depend on.
// It has no Node and no files beside it, so a version or skill that wasn't
// built in fails here. Logging in through the browser is cli-login.spec.ts;
// here the token comes from the dashboard.

const ROOT = join(import.meta.dirname, "../..");
const CLI_PACKAGE = join(ROOT, "packages/cli");
const INSTALL_SH = join(CLI_PACKAGE, "install/install.sh");
const INSTALL_PS1 = join(CLI_PACKAGE, "install/install.ps1");
const { version: VERSION } = JSON.parse(readFileSync(join(CLI_PACKAGE, "package.json"), "utf8")) as { version: string };

/** Every command, as the README's table and `tellfix --help` list them. */
const COMMANDS = [
  "login",
  "logout",
  "whoami",
  "project list",
  "project view",
  "project create",
  "issue list",
  "issue view",
  "issue update",
  "issue similar",
  "issue merge",
  "issue send",
  "issue import",
  "api",
  "skill install",
  "skill print",
  "init",
];

/** This machine's binary, gzipped, and its SHA256SUMS, as a release has them. */
function build(dir: string): void {
  execFileSync("pnpm", ["run", "build:binaries", "--host", "--out", dir], { cwd: CLI_PACKAGE });
}

interface Download {
  /** What to give install.sh as TELLFIX_DOWNLOAD_URL. */
  url: string;
  /** What SHA256SUMS says, for a test that tampers with it. */
  sums: string;
  /** Serves this machine's build under another platform's name too, in
   *  SHA256SUMS as well: install.ps1 asks for the Windows one. */
  alias(name: string): void;
  /** install.ps1, served at /install.ps1 for `irm | iex`. */
  ps1: string;
  close(): Promise<void>;
}

/** tellfix.app/cli, as the site serves a release, from the files `build`
 *  made. */
async function serve(dir: string): Promise<Download> {
  const files = new Map<string, Buffer | string>();
  const server = createServer((req, res) => {
    const path = req.url ?? "";
    const prefix = `/cli/v${VERSION}/`;
    const body =
      path === "/install.ps1"
        ? download.ps1
        : path === "/cli/latest"
          ? `${VERSION}\n`
          : path === `${prefix}SHA256SUMS`
            ? download.sums
            : path.startsWith(prefix)
              ? files.get(path.slice(prefix.length))
              : undefined;
    if (body === undefined) res.writeHead(404).end("Not found\n");
    else res.writeHead(200).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const sums = readFileSync(join(dir, "SHA256SUMS"), "utf8");
  for (const line of sums.trim().split("\n")) {
    const name = line.split(/\s+/)[1] ?? "";
    files.set(name, readFileSync(join(dir, name)));
  }
  const download: Download = {
    url: `http://127.0.0.1:${port}/cli`,
    sums,
    alias(name) {
      const [, built] = sums.trim().split(/\s+/);
      const bytes = files.get(built ?? "");
      if (!(bytes instanceof Buffer)) throw new Error("Nothing built to serve");
      files.set(name, bytes);
      download.sums += `${createHash("sha256").update(bytes).digest("hex")}  ${name}\n`;
    },
    ps1: "",
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
  return download;
}

interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
}

interface Machine {
  /** Where its login is kept (TELLFIX_CONFIG_DIR). */
  config: string;
  /** Its home directory, where `skill install` writes. */
  home: string;
  /** Where install.sh puts `tellfix` (TELLFIX_INSTALL_DIR). */
  bin: string;
}

function machine(root: string): Machine {
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  return { config: join(root, "config"), home, bin: join(root, "bin") };
}

/** Runs a program with nothing inherited from whoever runs the tests. */
function spawned(
  command: string,
  args: string[],
  on: Machine,
  opts: { env?: Record<string, string>; stdin?: string; cwd?: string } = {},
): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: opts.cwd ?? on.home,
      env: { PATH: process.env.PATH ?? "", HOME: on.home, USERPROFILE: on.home, ...opts.env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(opts.stdin ?? "");
  });
}

/** install.sh, as `curl -fsSL https://tellfix.app/install.sh | sh` runs it. */
function install(on: Machine, from: Download, env: Record<string, string> = {}): Promise<Ran> {
  return spawned("sh", [INSTALL_SH], on, {
    env: {
      SHELL: "/bin/bash",
      TELLFIX_DOWNLOAD_URL: from.url,
      TELLFIX_INSTALL_DIR: on.bin,
      TELLFIX_SKIP_SIGNATURE: "1",
      ...env,
    },
  });
}

/** The installed `tellfix`, as a script or an agent runs it: no terminal. */
function run(
  on: Machine,
  args: string[],
  opts: { env?: Record<string, string>; stdin?: string; cwd?: string } = {},
): Promise<Ran> {
  return spawned(join(on.bin, "tellfix"), args, on, {
    ...opts,
    env: { CI: "true", TELLFIX_URL: API_URL, TELLFIX_CONFIG_DIR: on.config, ...opts.env },
  });
}

/** The smallest PNG there is: one transparent pixel. */
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

/** A session replay as rrweb records one: the checkout page, then a click on Pay. */
const SESSION = [
  { type: 4, data: { href: "https://shop.acme.test/checkout", width: 1280, height: 800 }, timestamp: 1_000 },
  {
    type: 2,
    timestamp: 1_010,
    data: {
      node: {
        type: 0,
        id: 1,
        childNodes: [
          {
            type: 2,
            id: 2,
            tagName: "button",
            attributes: { id: "pay" },
            childNodes: [{ type: 3, id: 3, textContent: "Pay now" }],
          },
        ],
      },
    },
  },
  { type: 3, data: { source: 2, type: 2, id: 3, x: 10, y: 10 }, timestamp: 3_200 },
];

/** A report as the widget posts one: a feature request needs only words, a
 *  bug report a screenshot too. */
async function report(
  projectKey: string,
  kind: "bug" | "feature",
  text: string,
  consoleErrors: string[] = [],
  session?: unknown[],
): Promise<string> {
  const form = new FormData();
  form.set(
    "json",
    JSON.stringify({
      projectKey,
      kind,
      text,
      metadata: {
        url: "https://shop.acme.test/checkout",
        title: "Checkout",
        viewport: { width: 1280, height: 800 },
        devicePixelRatio: 2,
        userAgent: "Mozilla/5.0",
        language: "en",
        timezone: "UTC",
        consoleErrors,
      },
    }),
  );
  if (kind === "bug") form.set("screenshot", new Blob([PIXEL], { type: "image/png" }), "screenshot.png");
  if (session) {
    const gz = gzipSync(JSON.stringify({ v: 1, events: session }));
    form.set("session", new Blob([gz], { type: "application/gzip" }), "session.json.gz");
  }
  const sent = await fetch(`${API_URL}/ingest`, { method: "POST", body: form });
  expect(sent.status, await sent.clone().text()).toBe(201);
  return ((await sent.json()) as { id: string }).id;
}

function json(ran: Ran): unknown {
  expect(ran.stderr).not.toContain("This is a bug in the Tellfix CLI");
  return JSON.parse(ran.stdout) as unknown;
}

test("the CLI from install.sh runs every command against the real backend", async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const built = testInfo.outputPath("release");
  build(built);
  const download = await serve(built);
  const laptop = machine(testInfo.outputPath("laptop"));
  const tellfix = (args: string[], opts?: Parameters<typeof run>[2]) => run(laptop, args, opts);

  await test.step("install.sh refuses a download that doesn't match its checksum", async () => {
    const real = download.sums;
    download.sums = real.replace(/^[0-9a-f]{64}/gm, "0".repeat(64));
    const tampered = await install(laptop, download);
    download.sums = real;
    expect(tampered.code).toBe(1);
    expect(tampered.stderr).toContain("does not match its checksum");
    expect(existsSync(join(laptop.bin, "tellfix"))).toBe(false);

    const missing = await install(laptop, download, { TELLFIX_VERSION: "9.9.9" });
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("could not download");
    expect(existsSync(join(laptop.bin, "tellfix"))).toBe(false);
  });

  await test.step("install.sh installs the newest version, and says how to put it on the PATH", async () => {
    const installed = await install(laptop, download);
    expect(installed.code, installed.stderr).toBe(0);
    expect(installed.stdout).toContain(`Installed tellfix ${VERSION} to ${join(laptop.bin, "tellfix")}`);
    const rc = process.platform === "darwin" ? "~/.bash_profile" : "~/.bashrc";
    expect(installed.stdout).toContain(`echo 'export PATH="${laptop.bin}:$PATH"' >> ${rc}`);
    expect(statSync(join(laptop.bin, "tellfix")).mode & 0o111).not.toBe(0);

    // run again, with it on the PATH: it updates in place, and says what's next
    const again = await install(laptop, download, {
      PATH: `${laptop.bin}:${process.env.PATH ?? ""}`,
      TELLFIX_VERSION: `v${VERSION}`,
    });
    expect(again.code, again.stderr).toBe(0);
    expect(again.stdout).toContain("Next: tellfix login");
  });

  await test.step("install.ps1 refuses a tampered download, and installs a good one", async () => {
    // PowerShell runs it on any OS; where there is none, it isn't tried
    if (spawnSync("pwsh", ["-Version"]).status !== 0) {
      testInfo.annotations.push({ type: "skipped step", description: "install.ps1: pwsh is not installed" });
      console.warn("cli.spec.ts: pwsh is not installed, so install.ps1 was not run");
      return;
    }
    // This machine's build, under the Windows name. Off Windows a file runs
    // only with its execute bit, which an .exe doesn't need.
    download.alias("tellfix-windows-x64.exe.gz");
    download.ps1 = readFileSync(INSTALL_PS1, "utf8").replace(
      /^ {4}& \$exe --version/m,
      "    if ($IsLinux -or $IsMacOS) { chmod +x $exe }\n$&",
    );
    expect(download.ps1).toContain("chmod +x $exe");
    const windows = machine(testInfo.outputPath("windows"));
    const exe = join(windows.bin, "tellfix.exe");
    const ps = (env: Record<string, string> = {}) =>
      spawned(
        "pwsh",
        ["-NoProfile", "-NonInteractive", "-Command", `irm ${download.url.replace(/\/cli$/, "")}/install.ps1 | iex`],
        windows,
        {
          env: {
            TELLFIX_DOWNLOAD_URL: download.url,
            TELLFIX_INSTALL_DIR: windows.bin,
            TELLFIX_SKIP_SIGNATURE: "1",
            ...env,
          },
        },
      );

    const real = download.sums;
    download.sums = real.replace(/^[0-9a-f]{64}/gm, "0".repeat(64));
    const tampered = await ps();
    download.sums = real;
    expect(tampered.code).not.toBe(0);
    expect(tampered.stderr).toContain("does not match its checksum");
    expect(existsSync(exe)).toBe(false);

    const installed = await ps();
    expect(installed.code, installed.stderr).toBe(0);
    expect(installed.stdout).toContain(`Installed tellfix ${VERSION} to ${exe}`);
    expect(installed.stdout).toContain("Next: tellfix login");
    const version = await spawned(exe, ["--version"], windows);
    expect(version.stdout.trim()).toBe(VERSION);
  });

  await test.step("--version and --help, with no server at all", async () => {
    const version = await tellfix(["--version"]);
    expect(version.code).toBe(0);
    expect(version.stdout.trim()).toBe(VERSION);

    const help = await tellfix(["--help"]);
    expect(help.code).toBe(0);
    // exactly these: a new command fails this until it has a step below
    const listed = help.stdout.split("Commands:\n")[1]?.split("\n\n")[0] ?? "";
    expect(listed.split("\n").map((line) => line.trim().split(/\s{2,}/)[0])).toEqual(COMMANDS);
    for (const command of COMMANDS) {
      const one = await tellfix([...command.split(" "), "--help"]);
      expect(one.code, command).toBe(0);
      expect(one.stdout, command).toContain(`Usage: tellfix ${command}`);
    }
  });

  await test.step("a wrong command line exits 2, before it asks the server anything", async () => {
    const unknown = await tellfix(["frobnicate"]);
    expect(unknown.code).toBe(2);
    expect(unknown.stdout).toBe("");

    // flags are checked before the login, so a typo is a typo even logged out
    const badKind = await tellfix(["issue", "list", "--kind", "bugs"]);
    expect(badKind.code).toBe(2);
    expect(badKind.stderr).toContain("--kind takes bug or feature");

    const nothing = await tellfix(["issue", "update", "0b9f3c1e-7d1a-4c0e-9f43-0f3a2b1c4d5e"]);
    expect(nothing.code).toBe(2);
    expect(nothing.stderr).toContain("Nothing to change");

    const plainHttp = await tellfix(["whoami", "--url", "http://tellfix.example.com"]);
    expect(plainHttp.code).toBe(2);
    expect(plainHttp.stderr).toContain("plain http");
  });

  await test.step("logged out, a command exits 4 and says how to log in", async () => {
    const who = await tellfix(["whoami"]);
    expect(who.code).toBe(4);
    expect(who.stderr).toContain(`Not logged in to ${API_URL}`);
    expect(who.stderr).toContain("tellfix login");
  });

  const lee = await person(browser, testInfo, "Lee", "lee.cli@acme.test");
  const { page } = lee;
  let token = "";
  await test.step("in the dashboard: a project, and a token for the CLI", async () => {
    await signIn(lee);
    await lee.say("creates the project Shop");
    await page.getByPlaceholder("Project name - e.g. Acme Store").fill("Shop");
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page).toHaveURL(/\/projects\/[0-9a-f-]+$/);

    await page.goto("/account/tokens");
    await lee.say("makes a token for the CLI under API tokens");
    await page.getByLabel("Token name").fill("release check");
    await page.getByRole("button", { name: "Create token" }).click();
    token = (await page.getByLabel("New token").textContent())?.trim() ?? "";
    expect(token).toMatch(/^tfx_/);
  });

  await test.step("TELLFIX_TOKEN works with no login saved", async () => {
    const sandbox = machine(testInfo.outputPath("sandbox"));
    const who = await run({ ...sandbox, bin: laptop.bin }, ["whoami", "--json"], { env: { TELLFIX_TOKEN: token } });
    expect(who.code).toBe(0);
    expect(json(who)).toMatchObject({ url: API_URL, email: lee.email, tokenFrom: "TELLFIX_TOKEN" });
  });

  await test.step("login --with-token refuses a bad token, and saves a good one privately", async () => {
    const refused = await tellfix(["login", "--with-token"], { stdin: "tfx_not_a_real_token\n" });
    expect(refused.code).toBe(4);
    expect((await tellfix(["whoami"])).code).toBe(4);

    const empty = await tellfix(["login", "--with-token"], { stdin: "" });
    expect(empty.code).toBe(2);

    const saved = await tellfix(["login", "--with-token"], { stdin: `${token}\n` });
    expect(saved.code).toBe(0);
    expect(saved.stderr).toContain(`Logged in to ${API_URL} as ${lee.email}`);
    expect(saved.stdout + saved.stderr).not.toContain(token);
    if (process.platform !== "win32") {
      expect(statSync(join(laptop.config, "credentials.json")).mode & 0o777).toBe(0o600);
    }

    const who = await tellfix(["whoami"]);
    expect(who.code).toBe(0);
    expect(who.stdout).toContain(`Logged in to ${API_URL} as`);
    expect(who.stdout).toContain("Token: saved by tellfix login");
  });

  let shop = { id: "", key: "", team: { id: "" } };
  await test.step("api: any request as yourself, with its answer and its status", async () => {
    const me = await tellfix(["api", "/api/me"]);
    expect(me.code).toBe(0);
    expect(json(me)).toMatchObject({ via: "token", session: { user: { email: lee.email } } });

    // a second project, made from the terminal
    const made = await tellfix(["project", "create", "Blog", "--origin", "https://blog.acme.test", "--json"]);
    expect(made.code).toBe(0);
    expect(json(made)).toMatchObject({ name: "Blog", allowedOrigins: ["https://blog.acme.test"] });

    const missing = await tellfix(["api", "/api/issues/00000000-0000-4000-8000-000000000000"]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("answered HTTP 404");

    expect((await tellfix(["api", "/api/me", "--method", "TRACE"])).code).toBe(2);
    expect((await tellfix(["api", "/api/projects", "--data", "{not json"])).code).toBe(2);
  });

  await test.step("project list and view, and naming the project", async () => {
    const listed = await tellfix(["project", "list"]);
    expect(listed.code).toBe(0);
    expect(listed.stdout).toMatch(/^ID\s+NAME\s+TEAM\s+ROLE\s+REPORTS/);
    expect(listed.stdout).toContain("Shop");
    expect(listed.stdout).toContain("Blog");
    expect(json(await tellfix(["project", "list", "--json"]))).toHaveLength(2);

    // two projects: a command about one has to be told which
    const which = await tellfix(["issue", "list"]);
    expect(which.code).toBe(2);
    expect(which.stderr).toContain("Which project?");
    const none = await tellfix(["issue", "list", "--project", "Nope"]);
    expect(none.code).toBe(1);
    expect(none.stderr).toContain("No project Nope");

    const viewed = await tellfix(["project", "view", "shop", "--json"]);
    expect(viewed.code).toBe(0);
    shop = json(viewed) as typeof shop;
    expect(shop.key).toMatch(/^pk_/);
    const text = await tellfix(["project", "view", shop.id]);
    expect(text.stdout).toMatch(new RegExp(`^Key:\\s+${shop.key}$`, "m"));

    // TELLFIX_PROJECT names it for every command; an empty project says so on stderr
    const empty = await tellfix(["issue", "list"], { env: { TELLFIX_PROJECT: "Shop" } });
    expect(empty.code).toBe(0);
    expect(empty.stdout).toBe("");
    expect(empty.stderr).toContain("No reports yet.");
    expect((await tellfix(["issue", "list", "--project", "Shop", "--json"])).stdout.trim()).toBe("[]");
  });

  let bug = "";
  let feature = "";
  await test.step("issue list and view show what the widget sent", async () => {
    bug = await report(shop.key, "bug", "Pay button does nothing", ["TypeError: cart is undefined"], SESSION);
    feature = await report(shop.key, "feature", "Let me pay with UPI");
    const inShop = { env: { TELLFIX_PROJECT: shop.id } };

    const listed = await tellfix(["issue", "list"], inShop);
    expect(listed.code).toBe(0);
    expect(listed.stdout).toContain(bug);
    expect(listed.stdout).toContain(feature);

    const bugs = json(await tellfix(["issue", "list", "--kind", "bug", "--json"], inShop)) as { id: string }[];
    expect(bugs.map((issue) => issue.id)).toEqual([bug]);

    const first = await tellfix(["issue", "list", "--status", "new", "--limit", "1"], inShop);
    expect(first.stdout.trim().split("\n")).toHaveLength(2);
    expect(first.stderr).toContain("Showing 1 of 2");

    const repo = testInfo.outputPath("shop-repo");
    mkdirSync(repo, { recursive: true });
    const viewed = await tellfix(["issue", "view", bug], { cwd: repo });
    expect(viewed.code).toBe(0);
    expect(viewed.stdout).toContain("Pay button does nothing");
    expect(viewed.stdout).toContain("bug report");
    expect(viewed.stdout).toContain("Console errors (1):");
    expect(viewed.stdout).toContain("TypeError: cart is undefined");
    // the files, saved where an agent working in the repo can open them,
    // fetched from the backend with the CLI's own login
    const saved = join(repo, ".tellfix", "issues", bug);
    expect(viewed.stdout).toContain(`Screenshot:      ${join(saved, "screenshot.png")}`);
    expect(readFileSync(join(saved, "screenshot.png"))).toEqual(PIXEL);
    expect(viewed.stdout).toContain('0:02  clicked the "Pay now" button');
    expect(readFileSync(join(saved, "steps.txt"), "utf8")).toContain('clicked the "Pay now" button');
    expect(readFileSync(join(repo, ".tellfix", "issues", ".gitignore"), "utf8")).toContain("*");
    expect(readFileSync(join(saved, "report.txt"), "utf8")).toBe(viewed.stdout);
    expect((json(await tellfix(["issue", "view", feature, "--json"])) as { id: string }).id).toBe(feature);

    const gone = await tellfix(["issue", "view", "00000000-0000-4000-8000-000000000000"]);
    expect(gone.code).toBe(1);
  });

  await test.step("issue update: several at once, and closing needs a reason", async () => {
    const raised = await tellfix(["issue", "update", bug, feature, "--priority", "high", "--json"]);
    expect(raised.code).toBe(0);
    expect(json(raised)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: bug, priority: "high" }),
        expect.objectContaining({ id: feature, priority: "high" }),
      ]),
    );

    const noReason = await tellfix(["issue", "update", feature, "--status", "closed"]);
    expect(noReason.code).toBe(2);
    expect(noReason.stderr).toContain("Closing needs a reason");

    const closed = await tellfix(["issue", "update", feature, "--reason", "duplicate"]);
    expect(closed.code).toBe(0);
    expect(closed.stdout.trim()).toBe(`${feature}  closed (duplicate), priority high`);

    // the dashboard shows the terminal's change
    await page.goto(`/projects/${shop.id}/issues/${feature}`);
    await lee.say("opens the feature request: closed from the terminal");
    await expect(page.getByText("Duplicate", { exact: true }).first()).toBeVisible();
  });

  await test.step("issue similar finds the same bug sent twice, and issue merge closes the copy", async () => {
    const again = await report(shop.key, "bug", "The pay button does nothing", ["TypeError: cart is undefined"]);
    const similar = await tellfix(["issue", "similar", again]);
    expect(similar.code, similar.stderr).toBe(0);
    expect(similar.stdout).toContain(bug);
    expect(similar.stdout).toContain("same page, same error, similar text");

    const merged = await tellfix(["issue", "merge", again, "--into", bug]);
    expect(merged.code, merged.stderr).toBe(0);
    expect(merged.stdout.trim()).toBe(`${again}  closed (duplicate) of ${bug}, priority none`);
    expect(json(await tellfix(["issue", "similar", bug, "--json"]))).toEqual([]);
  });

  await test.step("issue send files the report in Azure DevOps", async () => {
    const nowhere = await tellfix(["issue", "send", bug]);
    expect(nowhere.code).toBe(1);
    expect(nowhere.stderr).toContain("No destination configured");

    // Connected and set up through `tellfix api`, against the fake Azure
    // DevOps (backend/scripts/fake-azure-devops.ts): its organization, token,
    // project and team.
    const connected = await tellfix([
      "api",
      "/api/integrations/azure-devops/pat",
      "--data",
      JSON.stringify({ teamId: shop.team.id, organization: "acme", token: "fake-pat" }),
    ]);
    expect(connected.code).toBe(0);
    const connection = json(connected) as { id: string };
    const projects = json(await tellfix(["api", `/api/integrations/connections/${connection.id}/projects`])) as {
      id: string;
      name: string;
    }[];
    const webShop = projects.find((project) => project.name === "Web Shop");
    expect(webShop).toBeDefined();
    const backlog = { kind: "backlog", path: "Web Shop" };
    const saved = await tellfix([
      "api",
      `/api/projects/${shop.id}/destinations/azure-devops`,
      "--method",
      "PUT",
      "--data",
      JSON.stringify({
        connectionId: connection.id,
        config: {
          project: webShop,
          team: { id: "t-checkout", name: "Checkout Team" },
          areaPath: "Web Shop\\Checkout",
          bug: { type: "Bug", iteration: backlog },
          feature: { type: "User Story", iteration: backlog },
        },
      }),
    ]);
    expect(saved.code, saved.stdout + saved.stderr).toBe(0);

    const sent = await tellfix(["issue", "send", bug]);
    expect(sent.code, sent.stderr).toBe(0);
    const line = /^azure-devops: sent (\S+)$/m.exec(sent.stdout);
    expect(line?.[1]).toContain(FAKE_ADO_URL);

    const viewed = await tellfix(["issue", "view", bug]);
    expect(viewed.stdout).toContain("Sent to:");
    expect(viewed.stdout).toContain(`azure-devops: sent ${line?.[1]}`);

    // a name that is no tracker is a usage error
    expect((await tellfix(["issue", "send", bug, "--to", "carrier-pigeon"])).code).toBe(2);
  });

  await test.step("init puts the widget in an app, with the project's key", async () => {
    const site = testInfo.outputPath("site");
    mkdirSync(site, { recursive: true });
    const page = join(site, "index.html");
    writeFileSync(page, "<!doctype html>\n<html>\n  <body>\n    <h1>Shop</h1>\n  </body>\n</html>\n");

    // no terminal and no --yes: it shows the diff and writes nothing
    const asked = await tellfix(["init", "--project", "Shop"], { cwd: site });
    expect(asked.code).toBe(2);
    expect(asked.stdout).toContain(`+    <script src="${API_URL}/widget.js" data-project="${shop.key}"`);
    expect(readFileSync(page, "utf8")).not.toContain("data-project");

    const wrote = await tellfix(["init", "--project", "Shop", "--yes", "--json"], { cwd: site });
    expect(wrote.code).toBe(0);
    expect(json(wrote)).toMatchObject({ framework: "HTML", file: "index.html", written: true });
    expect(readFileSync(page, "utf8")).toContain(
      `data-project="${shop.key}" data-endpoint="${API_URL}/ingest"></script>\n  </body>`,
    );
  });

  await test.step("issue import brings over a BugHerd export once", async () => {
    const dir = testInfo.outputPath("export");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "bugherd.csv"),
      [
        "Local Task ID,Description,Status,Priority,Requester,Requester Email,URL,Created At,Tags",
        "7,Header logo is blurry,todo,critical,Ada,ada@shop.test,https://shop.acme.test/,2025-03-04 05:06:07 UTC,design",
        "8,Footer link goes nowhere,done,minor,,,https://shop.acme.test/about,2025-03-05,",
      ].join("\n"),
    );
    const inShop = { cwd: dir, env: { TELLFIX_PROJECT: shop.id } };

    const dry = await tellfix(["issue", "import", "bugherd.csv", "--dry-run"], inShop);
    expect(dry.code, dry.stderr).toBe(0);
    expect(dry.stdout).toContain("2 reports to import from bugherd");

    const imported = await tellfix(["issue", "import", "bugherd.csv"], inShop);
    expect(imported.code, imported.stderr).toBe(0);
    expect(imported.stdout.trim()).toBe("Imported 2, skipped 0 already there, 0 failed.");
    const again = json(await tellfix(["issue", "import", "bugherd.csv", "--json"], inShop)) as { skipped: number };
    expect(again.skipped).toBe(2);

    const resolved = json(await tellfix(["issue", "list", "--status", "resolved", "--json"], inShop)) as {
      text: string;
      imported?: { source: string; originalId: string };
    }[];
    expect(resolved).toEqual([
      expect.objectContaining({ text: "Footer link goes nowhere", imported: { source: "bugherd", originalId: "8" } }),
    ]);
  });

  await test.step("skill install writes the skill that skill print prints", async () => {
    const shipped = readFileSync(join(CLI_PACKAGE, "skills/tellfix/SKILL.md"), "utf8");
    const printed = await tellfix(["skill", "print"]);
    expect(printed.code).toBe(0);
    expect(printed.stdout.trimEnd()).toBe(shipped.trimEnd());

    const installed = await tellfix(["skill", "install"]);
    expect(installed.code).toBe(0);
    const paths = installed.stdout.trim().split("\n");
    expect(paths).toEqual([
      join(laptop.home, ".claude/skills/tellfix/SKILL.md"),
      join(laptop.home, ".agents/skills/tellfix/SKILL.md"),
    ]);
    for (const path of paths) expect(readFileSync(path, "utf8")).toBe(shipped);

    const repo = testInfo.outputPath("repo");
    mkdirSync(repo, { recursive: true });
    const inRepo = await tellfix(["skill", "install", "--agent", "claude", "--project"], { cwd: repo });
    expect(inRepo.code).toBe(0);
    expect(inRepo.stdout.trim()).toBe(join(repo, ".claude/skills/tellfix/SKILL.md"));
    expect((await tellfix(["skill", "install", "--agent", "notepad"])).code).toBe(2);

    // An agent with a folder of its own gets the skill once it is installed.
    mkdirSync(join(laptop.home, ".cline"), { recursive: true });
    const withCline = await tellfix(["skill", "install"]);
    expect(withCline.code).toBe(0);
    expect(withCline.stdout.trim().split("\n")).toEqual([
      join(laptop.home, ".claude/skills/tellfix/SKILL.md"),
      join(laptop.home, ".agents/skills/tellfix/SKILL.md"),
      join(laptop.home, ".cline/skills/tellfix/SKILL.md"),
    ]);
    expect(readFileSync(join(laptop.home, ".cline/skills/tellfix/SKILL.md"), "utf8")).toBe(shipped);
  });

  await test.step("logout ends the token everywhere it was used", async () => {
    const out = await tellfix(["logout"]);
    expect(out.code).toBe(0);
    expect(out.stderr).toContain(`Logged out of ${API_URL}`);
    expect((await tellfix(["whoami"])).code).toBe(4);

    // the same token, from the environment, is refused too: it was revoked
    const stale = await tellfix(["whoami"], { env: { TELLFIX_TOKEN: token } });
    expect(stale.code).toBe(4);
    expect(stale.stderr).toContain("did not accept the token");
    expect(stale.stderr).toContain("Check TELLFIX_TOKEN.");

    await page.goto("/account/tokens");
    await lee.say("after tellfix logout, the CLI's token is gone");
    await expect(page.getByRole("heading", { name: "API tokens" })).toBeVisible();
    await expect(page.getByText("No tokens yet.")).toBeVisible();
  });

  await lee.context.close();
  await download.close();
});
