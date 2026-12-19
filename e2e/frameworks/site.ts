import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, createReadStream, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import type { TestInfo } from "@playwright/test";

import { API_URL, FRAMEWORKS_PORT } from "../env.ts";
import { APPS, REGISTRY_AS_OF, type FrameworkApp } from "./apps.ts";

// Installs, builds and serves one of the apps the way its developer would.
//
// The work happens in a copy outside the checkout. Inside it, Node would find
// this workspace's own node_modules above the app and npm would find pnpm's
// workspace, and either could hide a dependency `@tellfix/web` forgot to
// declare. Out there the app has only what npm gave it.

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

const WORK = join(tmpdir(), "tellfix-e2e-frameworks");
const LOGS = here("../logs/frameworks");

/** What the guides print, and what the test puts in its place. */
const PLACEHOLDERS: [string, string][] = [
  ["https://app.tellfix.app/ingest", `${API_URL}/ingest`],
  // served beside the page, as a self-hosted install serves it
  ["https://app.tellfix.app/widget.js", "/widget.js"],
];

/** Runs a command in `cwd` with its output added to `log`; rejects, with the
 *  end of that output, when it fails. */
function run(command: string, args: string[], cwd: string, log: string): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, CI: "true" } });
    let tail = "";
    const keep = (chunk: Buffer) => {
      tail = (tail + chunk.toString("utf8")).slice(-4000);
      void appendFile(log, chunk);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("error", fail);
    child.on("close", (code) => {
      if (code === 0) done();
      else fail(new Error(`${command} ${args.join(" ")} exited with ${code} in ${cwd}:\n${tail}`));
    });
  });
}

/**
 * A fresh copy of the app, pointed at `projectKey` and this run's backend,
 * with its framework installed at the versions its package.json pins,
 * `@tellfix/web` installed from the packed tarball, and its production build
 * made. The script-tag, tag-manager and Segment pages have nothing to
 * install: they get the widget's two files beside them. Returns the copy's
 * folder.
 */
export async function build(app: FrameworkApp, projectKey: string, testInfo: TestInfo): Promise<string> {
  const dir = join(WORK, app.name);
  rmSync(dir, { recursive: true, force: true });
  cpSync(here(`./apps/${app.name}`), dir, { recursive: true });

  const config = join(dir, app.config);
  let text = readFileSync(config, "utf8").replaceAll("pk_your_project_key", projectKey);
  for (const [printed, real] of PLACEHOLDERS) text = text.replaceAll(printed, real);
  if (!text.includes(projectKey)) throw new Error(`${app.config} has no project key placeholder`);
  writeFileSync(config, text);

  if (app.name === "script-tag" || app.name === "tag-manager" || app.name === "segment") {
    for (const file of [
      "widget.js",
      "widget-app.js",
      "widget-capture-screenshot.js",
      "widget-capture-record.js",
    ]) {
      copyFileSync(here(`../../widget/dist/${file}`), join(dir, file));
    }
    return dir;
  }

  const tarball = process.env.TELLFIX_WEB_TARBALL;
  if (!tarball) throw new Error("TELLFIX_WEB_TARBALL is unset: run this through playwright.frameworks.config.ts");
  mkdirSync(LOGS, { recursive: true });
  const log = join(LOGS, `${app.name}.log`);
  writeFileSync(log, "");
  try {
    // One install, as a host's would be: the app's own dependencies, the
    // SDK, and whatever the SDK says it needs beside it.
    await run(
      "npm",
      ["install", "--no-save", "--no-package-lock", "--no-audit", "--no-fund", `--before=${REGISTRY_AS_OF}`, tarball],
      dir,
      log,
    );
    await run("npm", ["run", "build"], dir, log);
  } finally {
    await testInfo.attach(`${app.name} install and build`, { path: log, contentType: "text/plain" });
  }
  return dir;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
};

/** Serves a folder of built files, for the apps whose build has no server of its own. */
function serveFiles(root: string, port: number): Promise<() => Promise<void>> {
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
    const file = resolve(root, `.${path.endsWith("/") ? `${path}index.html` : path}`);
    const found = file.startsWith(root + sep) && statSync(file, { throwIfNoEntry: false })?.isFile();
    if (!found) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    createReadStream(file)
      .on("error", () => res.destroy())
      .pipe(res);
  });
  return new Promise((ready, fail) => {
    server.on("error", fail);
    server.listen(port, () =>
      ready(
        () =>
          new Promise((closed) => {
            server.close(() => closed());
            // the page may still hold a connection open
            server.closeAllConnections();
          }),
      ),
    );
  });
}

/** Ends a server and whatever it started. */
function stop(child: ChildProcess): Promise<void> {
  return new Promise((gone) => {
    if (child.exitCode !== null || child.pid === undefined) {
      gone();
      return;
    }
    child.on("close", () => gone());
    // its own process group (detached, below), so anything it started goes too
    process.kill(-child.pid, "SIGTERM");
  });
}

export interface Site {
  url: string;
  stop(): Promise<void>;
}

/** Serves the production build `build()` left in `dir`, and waits until it answers. */
export async function serve(app: FrameworkApp, dir: string): Promise<Site> {
  const port = FRAMEWORKS_PORT + APPS.indexOf(app);
  const url = `http://localhost:${port}`;
  // Otherwise the test would pass or fail on whatever is already there.
  const taken = await fetch(url).then(
    () => true,
    () => false,
  );
  if (taken) throw new Error(`${url} is already answering: a server left over from an earlier run?`);
  if (app.files !== undefined) {
    return { url, stop: await serveFiles(resolve(dir, app.files), port) };
  }
  if (!app.start) throw new Error(`${app.name} has neither a server nor files to serve`);

  const [command = "", ...args] = app.start(port);
  let output = "";
  const child = spawn(command, args, {
    cwd: dir,
    detached: true,
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: "production",
      PATH: `${join(dir, "node_modules", ".bin")}${delimiter}${process.env.PATH ?? ""}`,
    },
  });
  const keep = (chunk: Buffer) => (output = (output + chunk.toString("utf8")).slice(-4000));
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);
  // a command that could not start: the loop below reports it, with this
  child.on("error", (error) => (output += `\n${error.message}`));

  for (let tries = 0; tries < 300; tries++) {
    if (child.exitCode !== null || child.pid === undefined) {
      throw new Error(`${app.name}'s server (${command}) stopped with ${child.exitCode}:\n${output}`);
    }
    const up = await fetch(url).then(
      (res) => res.ok,
      () => false,
    );
    if (up) return { url, stop: () => stop(child) };
    await new Promise((later) => setTimeout(later, 200));
  }
  await stop(child);
  throw new Error(`${app.name}'s server did not answer at ${url}:\n${output}`);
}
