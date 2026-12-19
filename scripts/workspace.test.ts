// Rules about the workspace as a whole: what each package may depend on, what
// gets published, and that every setting the backend reads is documented.
// Run with `pnpm test:repo` (part of `pnpm verify`).
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

type Manifest = {
  name: string;
  version: string;
  private?: boolean;
  license?: string;
  repository?: unknown;
  files?: string[];
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

const ROOT = new URL("../", import.meta.url);
/** Rules on as errors in .oxlintrc.json today. */
const MIN_RULES_ON = 554;
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");
const manifest = (dir: string): Manifest => JSON.parse(read(`${dir}/package.json`));
const deps = (dir: string) => Object.keys(manifest(dir).dependencies ?? {});

/** The packages on npm: the web SDK and the CLI. Everything else stays in the
 *  monorepo: the web package's build bundles core, react, widget and shared
 *  into it, and the CLI uses shared for types only. */
const PUBLISHED = ["packages/web", "packages/cli"];
const PRIVATE = [
  ...["shared", "core", "react", "server", "integrations", "replay", "vscode"].map((name) => `packages/${name}`),
  "widget",
  "extension",
  "integrations/segment",
  "backend",
  "dashboard",
  "e2e",
];
/** An app per framework, for the browser test that installs the web package into each. */
const FRAMEWORK_APPS = "e2e/frameworks/apps/";

describe("publishing", () => {
  it("publishes only @tellfix/web and @tellfix/cli, and nothing they can't install", () => {
    expect(PUBLISHED.map((dir) => manifest(dir).name)).toEqual(["@tellfix/web", "@tellfix/cli"]);
    for (const dir of PUBLISHED) {
      const m = manifest(dir);
      expect(m.private, dir).toBeUndefined();
      // A published package can't depend on one that isn't: npm would fail to install it.
      for (const name of [...deps(dir), ...Object.keys(m.peerDependencies ?? {})]) expect(name, dir).not.toMatch(/^@tellfix\//);
      // npm and jsDelivr link the package to its folder here, and ship its licence.
      expect(m.repository, dir).toEqual({ type: "git", url: "git+https://github.com/tellfix/tellfix.git", directory: dir });
      expect(m.license, dir).toBe("MIT");
      expect(m.files, dir).toContain("LICENSE");
      expect(readFileSync(new URL(`${dir}/LICENSE`, ROOT), "utf8"), dir).toMatch(/^MIT License\n/);
    }
    const all = execFileSync("git", ["ls-files", "package.json", "*/package.json"], { cwd: fileURLToPath(ROOT), encoding: "utf8" })
      .split("\n")
      .filter((file) => file !== "" && file !== "package.json" && !file.includes("node_modules"))
      .map((file) => file.replace(/\/package\.json$/, ""));
    // The frameworks test's apps (e2e/frameworks/apps) are not packages of
    // this workspace: npm installs each on its own. They are private too.
    const apps = all.filter((dir) => dir.startsWith(FRAMEWORK_APPS));
    expect(apps.length).toBeGreaterThan(5);
    expect(all.filter((dir) => !apps.includes(dir)).toSorted()).toEqual([...PUBLISHED, ...PRIVATE].toSorted());
    for (const dir of [...PRIVATE, ...apps]) expect(manifest(dir).private, dir).toBe(true);
  });

  it("names every package @tellfix/*, never a person's scope", () => {
    for (const dir of [...PUBLISHED, ...PRIVATE]) {
      // The VS Code extension's name is half its id in the stores
      // (tellfix.tellfix-vscode), and vsce refuses a scoped one.
      if (dir === "packages/vscode") continue;
      expect(manifest(dir).name, dir).toMatch(/^@tellfix\//);
    }
  });
});

describe("what each library may depend on", () => {
  it("shared is types only and depends on nothing", () => {
    expect(deps("packages/shared")).toEqual([]);
  });

  it("core has no React", () => {
    const m = manifest("packages/core");
    expect([...deps("packages/core"), ...Object.keys(m.peerDependencies ?? {})]).not.toContain("react");
  });

  it("react takes React as a peer, so a host ends up with one copy", () => {
    expect(deps("packages/react")).not.toContain("react");
    expect(Object.keys(manifest("packages/react").peerDependencies ?? {})).toContain("react");
  });

  it("web bundles the browser packages, so a host installs only the libraries they use", () => {
    const m = manifest("packages/web");
    expect(deps("packages/web").toSorted()).toEqual(["modern-screenshot", "rrweb"]);
    expect(Object.keys(m.peerDependencies ?? {}).toSorted()).toEqual(["react", "react-dom"]);
    const dev = Object.keys((m as Manifest & { devDependencies?: Record<string, string> }).devDependencies ?? {});
    expect(dev.filter((name) => name.startsWith("@tellfix/")).toSorted()).toEqual([
      "@tellfix/core",
      "@tellfix/react",
      "@tellfix/shared",
      "@tellfix/widget",
    ]);
  });

  it("cli and integrations have no runtime dependencies beyond shared's types and the CLI's timeline, environment, crash and Sentry links", () => {
    // The CLI is published, so shared (types only, erased by tsc) is a dev dependency.
    expect(deps("packages/cli")).toEqual([]);
    expect(deps("packages/integrations").toSorted()).toEqual(["@tellfix/cli", "@tellfix/shared"]);
    // Integrations takes four Node-free modules from the CLI, so a ticket words a
    // request, where a report came from and an app's crash, and links a Sentry id,
    // as the CLI and the MCP server do; nothing else of it.
    const files = execFileSync("git", ["ls-files", "packages/integrations/src/*.ts"], { cwd: fileURLToPath(ROOT), encoding: "utf8" })
      .split("\n")
      .filter((file) => file !== "");
    const fromCli = files.flatMap((file) => [...read(file).matchAll(/from "(@tellfix\/cli[^"]*)"/g)].map((m) => m[1]));
    expect(fromCli.length).toBeGreaterThan(0);
    expect(new Set(fromCli)).toEqual(
      new Set([
        "@tellfix/cli/src/crash.ts",
        "@tellfix/cli/src/environment.ts",
        "@tellfix/cli/src/timeline.ts",
        "@tellfix/cli/src/sentry.ts",
      ]),
    );
    // sentry.ts takes nothing but shared's types
    expect([...read("packages/cli/src/sentry.ts").matchAll(/^import (type )?.*from "([^"]+)"/gm)].map((m) => `${m[1] ?? ""}${m[2]}`)).toEqual([
      "type @tellfix/shared",
    ]);
    // and those modules reach nothing outside the CLI's own Node-free files
    expect([...read("packages/cli/src/timeline.ts").matchAll(/from "([^"]+)"/g)].map((m) => m[1]).toSorted()).toEqual([
      "./format.ts",
      "./steps.ts",
      "@tellfix/shared",
    ]);
    expect([...read("packages/cli/src/environment.ts").matchAll(/from "([^"]+)"/g)].map((m) => m[1])).toEqual([
      "@tellfix/shared",
    ]);
    expect([...read("packages/cli/src/crash.ts").matchAll(/from "([^"]+)"/g)].map((m) => m[1]).toSorted()).toEqual([
      "./format.ts",
      "@tellfix/shared",
    ]);
  });

  it("cli imports shared only as types, which tsc erases, so the published CLI never needs it", () => {
    const files = execFileSync("git", ["ls-files", "packages/cli/src/*.ts"], { cwd: fileURLToPath(ROOT), encoding: "utf8" })
      .split("\n")
      .filter((file) => file !== "" && !file.endsWith(".test.ts") && !file.includes("/test/"));
    expect(files.length).toBeGreaterThan(10);
    const valueImports = files.flatMap((file) =>
      [...read(file).matchAll(/^(import|export)(?! type)[^;]*from "@tellfix\/[^"]+"/gm)].map((m) => `${file}: ${m[0]}`),
    );
    expect(valueImports).toEqual([]);
  });

  it("the VS Code extension bundles everything, and takes only Node-free modules from the CLI", () => {
    // It ships as one bundled file in a .vsix, so every package is a dev dependency.
    expect(deps("packages/vscode")).toEqual([]);
    const files = execFileSync("git", ["ls-files", "packages/vscode/src/*.ts"], { cwd: fileURLToPath(ROOT), encoding: "utf8" })
      .split("\n")
      .filter((file) => file !== "");
    const fromCli = new Set(files.flatMap((file) => [...read(file).matchAll(/from "(@tellfix\/cli[^"]*)"/g)].map((m) => m[1])));
    expect(fromCli).toEqual(
      new Set([
        "@tellfix/cli/src/agent-prompt.ts",
        "@tellfix/cli/src/device-flow.ts",
        "@tellfix/cli/src/steps.ts",
        "@tellfix/cli/src/timeline.ts",
      ]),
    );
    // the device flow is the CLI's login too, so it reaches nothing but shared's types
    expect([...read("packages/cli/src/device-flow.ts").matchAll(/from "([^"]+)"/g)].map((m) => m[1])).toEqual(["@tellfix/shared"]);
  });

  it("server needs zod and nothing else", () => {
    expect(deps("packages/server").toSorted()).toEqual(["@tellfix/shared", "zod"]);
  });

  it("replay ships plain CSS, no Tailwind", () => {
    expect(deps("packages/replay").filter((d) => d.includes("tailwind"))).toEqual([]);
  });
});

describe("licences", () => {
  it("are AGPL-3.0 for the app, and MIT for what goes into other people's sites and tools", () => {
    expect(read("LICENSE")).toMatch(/^\s+GNU AFFERO GENERAL PUBLIC LICENSE\n\s+Version 3, 19 November 2007\n/);
    for (const dir of ["backend", "dashboard", "e2e"]) expect(manifest(dir).license, dir).toBe("AGPL-3.0-only");
    // the widget, the libraries, the CLI and the extensions: a folder's own LICENSE is the one that applies to it
    const mit = ["widget", "extension", "integrations/segment", ...PUBLISHED, ...PRIVATE.filter((dir) => dir.startsWith("packages/"))];
    for (const dir of mit) {
      expect(manifest(dir).license, dir).toBe("MIT");
      expect(read(`${dir}/LICENSE`), dir).toMatch(/^MIT License\n/);
    }
    for (const dir of ["integrations/shopify", "docs/examples"]) expect(read(`${dir}/LICENSE`), dir).toMatch(/^MIT License\n/);
    // these two follow their platforms: WordPress plugins are GPL, Tag Manager templates Apache
    expect(read("integrations/wordpress/LICENSE")).toContain("GNU GENERAL PUBLIC LICENSE");
    expect(read("integrations/gtm/LICENSE")).toContain("Apache License");
  });
});

describe("the site", () => {
  it("lives in its own repository, and nothing here reads it", () => {
    // tellfix.app is not part of this workspace: no file may reach for a
    // folder beside this repository.
    const names = spawnSync("git", ["grep", "-n", "-I", "-E", "(^|[^[:alnum:]_./-])marketing/|tellfix-landing", "--", ".", ":!scripts/workspace.test.ts"], {
      cwd: fileURLToPath(ROOT),
      encoding: "utf8",
    });
    // exits 1 when nothing matches, which is the answer wanted
    expect(names.status).toBe(1);
    expect(names.stdout.trim()).toBe("");
  });
});

describe("docs/self-hosting.md", () => {
  it("names every setting backend/src/env.ts reads", () => {
    const vars = new Set(
      [...read("backend/src/env.ts").matchAll(/process\.env\.([A-Z][A-Z0-9_]+)|\(\s*"([A-Z][A-Z0-9_]+)"/g)].map(
        (m) => m[1] ?? m[2] ?? "",
      ),
    );
    expect(vars.size).toBeGreaterThan(40);
    const doc = read("docs/self-hosting.md");
    expect([...vars].filter((name) => !new RegExp(`\\b${name}\\b`).test(doc))).toEqual([]);
  });
});

describe("lint", () => {
  it("is switched off only for one line at a time, with a reason", () => {
    const source = execFileSync("git", ["ls-files", "*.ts", "*.tsx", "*.js", "*.mjs"], { cwd: fileURLToPath(ROOT), encoding: "utf8" })
      .split("\n")
      .filter((file) => file !== "" && !file.includes("/_generated/"));
    expect(source.length).toBeGreaterThan(300);
    const offences = source.flatMap((file) =>
      read(file)
        .split("\n")
        .flatMap((line, i) => {
          const disable = /(?:oxlint|eslint)-disable(-next-line|-line)?\b(.*)/.exec(line);
          if (!disable) return [];
          const oneLine = disable[1] !== undefined;
          const reason = / -- \S/.test(disable[2] ?? "");
          return oneLine && reason ? [] : [`${file}:${i + 1}`];
        }),
    );
    expect(offences).toEqual([]);
  });
});

describe("steps that can't be taken back", () => {
  it("release publishes only when asked to by name", async () => {
    const { releaseRefusal } = await import("./guards.mjs");
    expect(releaseRefusal({})).toContain("TELLFIX_RELEASE=publish");
    expect(releaseRefusal({ TELLFIX_RELEASE: "yes" })).not.toBeNull();
    expect(releaseRefusal({ TELLFIX_RELEASE: "publish" })).toBeNull();
    expect(JSON.parse(read("package.json")).scripts.release).toMatch(/^node scripts\/guards\.mjs release && /);
  });

  it("deploys from CI only on main, and by hand only when asked for", async () => {
    const { deployRefusal } = await import("./guards.mjs");
    expect(deployRefusal({ CI: "true", GITHUB_REF: "refs/heads/main" })).toBeNull();
    expect(deployRefusal({ TELLFIX_DEPLOY: "by-hand" })).toBeNull();
    expect(deployRefusal({})).toContain("TELLFIX_DEPLOY=by-hand");
    expect(deployRefusal({ CI: "true", GITHUB_REF: "refs/heads/feature" })).not.toBeNull();
    expect(manifest("backend").scripts?.["deploy:worker"]).toMatch(/^node \.\.\/scripts\/guards\.mjs deploy && /);
  });

  it("migrates production only where it deploys, and only against a database named outright", async () => {
    const { migrateRefusal } = await import("./guards.mjs");
    const main = { CI: "true", GITHUB_REF: "refs/heads/main" };
    expect(migrateRefusal({ ...main, DATABASE_URL: "postgres://db" })).toBeNull();
    expect(migrateRefusal({ TELLFIX_DEPLOY: "by-hand", DATABASE_URL: "postgres://db" })).toBeNull();
    // never falls back to backend/.env's database
    expect(migrateRefusal(main)).toContain("DATABASE_URL");
    expect(migrateRefusal({ ...main, DATABASE_URL: "" })).toContain("DATABASE_URL");
    expect(migrateRefusal({ DATABASE_URL: "postgres://db" })).toContain("TELLFIX_DEPLOY=by-hand");
    expect(migrateRefusal({ CI: "true", GITHUB_REF: "refs/heads/feature", DATABASE_URL: "postgres://db" })).not.toBeNull();
    expect(JSON.parse(read("backend/package.json")).scripts["deploy:migrate"]).toBe(
      "node ../scripts/guards.mjs migrate && drizzle-kit migrate",
    );
  });

  it("deploys the app only after its migrations have run", () => {
    const ci = read(".github/workflows/ci.yml");
    const start = ci.indexOf("\n  deploy-app:\n");
    const end = ci.indexOf("\n  release-cli:\n");
    expect(end).toBeGreaterThan(start);
    expect(start).toBeGreaterThan(0);
    const job = ci.slice(start, end);
    const migrate = job.indexOf("run: pnpm -F @tellfix/backend deploy:migrate");
    expect(migrate).toBeGreaterThan(0);
    // a failed migration fails the job before the Worker deploys: no step may carry on past it
    expect(job).not.toMatch(/continue-on-error|\|\| true/);
    expect(job.indexOf("run: pnpm -F @tellfix/backend deploy:worker")).toBeGreaterThan(migrate);
    expect(job.slice(migrate)).toMatch(/^\s*run: .*\n\s*env:\n(?:\s*#.*\n)*\s*DATABASE_URL: \$\{\{ secrets\.DATABASE_URL \}\}/);
  });

  type LintConfig = {
    categories?: Record<string, unknown>;
    rules: Record<string, unknown>;
    overrides?: { rules?: Record<string, unknown> }[];
  };
  // oxlint takes "error"/"deny"/2 for error and "warn"/1 for warn; compare one spelling.
  const severity = (v: unknown) => {
    const s = Array.isArray(v) ? v[0] : v;
    if (s === 2 || s === "deny") return "error";
    if (s === 1) return "warn";
    return s;
  };

  it("never switches a lint rule off: the rule count only goes up", () => {
    const config = JSON.parse(read(".oxlintrc.json")) as LintConfig;
    const on = Object.values(config.rules).filter((v) => severity(v) === "error");
    // Raise this when a rule comes on; never lower it.
    expect(on.length).toBeGreaterThanOrEqual(MIN_RULES_ON);
  });

  it("never leaves a lint rule at warn: `pnpm lint` only fails on errors", () => {
    const config = JSON.parse(read(".oxlintrc.json")) as LintConfig;
    const all = [
      ...Object.entries(config.categories ?? {}).map(([category, v]) => [`category ${category}`, v] as const),
      ...Object.entries(config.rules),
      ...(config.overrides ?? []).flatMap((override) => Object.entries(override.rules ?? {})),
    ];
    expect(all.filter(([, v]) => severity(v) === "warn").map(([name]) => name)).toEqual([]);
  });
});

type WorkflowJob = {
  id: string;
  hasRunsOn: boolean;
  timeoutMinutes: string | undefined;
};

function parseWorkflowJobs(source: string): WorkflowJob[] {
  const jobs: WorkflowJob[] = [];
  let inJobs = false;
  let jobIndent: number | undefined;
  let propIndent: number | undefined;
  let blockIndent: number | undefined;
  let current: WorkflowJob | undefined;

  for (const rawLine of source.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;

    const indent = rawLine.length - rawLine.trimStart().length;
    if (blockIndent !== undefined) {
      if (indent > blockIndent) continue;
      blockIndent = undefined;
    }

    if (!inJobs) {
      if (indent === 0 && /^jobs:\s*(?:#.*)?$/.test(trimmed)) inJobs = true;
      continue;
    }

    if (indent === 0) break;

    if (jobIndent === undefined) jobIndent = indent;
    if (indent === jobIndent) {
      const match = /^(["']?)([A-Za-z0-9_-]+)\1:\s*(?:#.*)?$/.exec(trimmed);
      // A key this parser can't read must fail loudly: skipping it would
      // credit that job's runs-on and timeout to the job before it.
      if (!match) throw new Error(`unrecognised workflow job key: ${trimmed}`);
      current = { id: match[2] ?? "", hasRunsOn: false, timeoutMinutes: undefined };
      jobs.push(current);
      propIndent = undefined;
      continue;
    }

    if (!current || indent < jobIndent) continue;
    if (propIndent === undefined) propIndent = indent;

    if (indent === propIndent) {
      if (/^runs-on:(?:\s|$)/.test(trimmed)) current.hasRunsOn = true;
      const timeout = /^timeout-minutes:\s*(.*)$/.exec(trimmed);
      if (timeout) {
        current.timeoutMinutes = (timeout[1] ?? "").replace(/\s+#.*$/, "").trim();
      }
    }

    if (/:\s*[|>][+-]?\d*(?:\s+#.*)?$/.test(trimmed)) {
      blockIndent = indent;
    }
  }

  return jobs;
}

describe("GitHub Actions", () => {
  it("pins every external action to a 40-character commit SHA", () => {
    const files = execFileSync("git", ["ls-files", ".github/*.yml", ".github/*.yaml"], {
      cwd: fileURLToPath(ROOT),
      encoding: "utf8",
    })
      .split("\n")
      .filter((file) => file !== "");
    expect(files.length).toBeGreaterThanOrEqual(3);
    let external = 0;
    const offences = files.flatMap((file) =>
      read(file)
        .split("\n")
        .flatMap((line, i) => {
          const match = /^\s*(?:-\s+)?uses:\s*(.+)$/.exec(line);
          if (!match) return [];
          const ref = (match[1] ?? "").replace(/\s+#.*$/, "").trim().replace(/^["']|["']$/g, "");
          if (ref.startsWith("./")) return [];
          external += 1;
          return /^[^@\s]+@[0-9a-f]{40}$/.test(ref) ? [] : [`${file}:${i + 1}: ${ref}`];
        }),
    );
    expect(external).toBeGreaterThan(0);
    expect(offences).toEqual([]);
  });

  it("sets a positive integer timeout-minutes on every runnable workflow job", () => {
    const files = execFileSync("git", ["ls-files", ".github/workflows/*.yml", ".github/workflows/*.yaml"], {
      cwd: fileURLToPath(ROOT),
      encoding: "utf8",
    })
      .split("\n")
      .filter((file) => file !== "");
    expect(files.length).toBeGreaterThanOrEqual(3);
    const checked: string[] = [];
    const offences = files.flatMap((file) =>
      parseWorkflowJobs(read(file)).flatMap((job) => {
        if (!job.hasRunsOn) return [];
        checked.push(`${file}: jobs.${job.id}`);
        return job.timeoutMinutes !== undefined && /^[1-9]\d*$/.test(job.timeoutMinutes)
          ? []
          : [`${file}: jobs.${job.id} (timeout-minutes: ${job.timeoutMinutes ?? "missing"})`];
      }),
    );
    // Named jobs, not a count: proves the parser reads each workflow without
    // breaking whenever a job is added or removed.
    expect(checked).toEqual(
      expect.arrayContaining([
        ".github/workflows/ci.yml: jobs.scope",
        ".github/workflows/ci.yml: jobs.changes",
        ".github/workflows/ci.yml: jobs.release-cli",
        ".github/workflows/cli-install.yml: jobs.install",
        ".github/workflows/wordpress.yml: jobs.tag",
        ".github/workflows/wordpress.yml: jobs.verify",
        ".github/workflows/wordpress.yml: jobs.publish",
      ]),
    );
    expect(offences).toEqual([]);
  });

  it("reads the WordPress plugin's version from its header, TELLFIX_VERSION and readme, as the release checks the tag against", () => {
    // The release workflow's own lines, run against the plugin as it is, so a
    // reformatted header or define fails here instead of on a release tag.
    const reads = read(".github/workflows/wordpress.yml")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^(header|constant|stable)="\$\(sed /.test(line));
    expect(reads.length).toBe(3);
    const out = execFileSync("sh", ["-c", `${reads.join("\n")}\nprintf '%s\\n' "$header" "$constant" "$stable"`], {
      cwd: fileURLToPath(ROOT),
      env: { ...process.env, PLUGIN_DIR: "integrations/wordpress" },
      encoding: "utf8",
    });
    const [header, constant, stable] = out.split("\n");
    expect(header).toMatch(/^\d+\.\d+\.\d+$/);
    expect([constant, stable]).toEqual([header, header]);
  });

  it("keeps the token out of git config in the WordPress release, whose publish job holds the SVN password", () => {
    const lines = read(".github/workflows/wordpress.yml").split("\n");
    const checkouts = lines.flatMap((line, i) => (/^\s*-\s+uses:\s*actions\/checkout@/.test(line) ? [i] : []));
    expect(checkouts.length).toBe(3);
    for (const at of checkouts) {
      const indent = (/^\s*/.exec(lines[at] ?? "")?.[0].length ?? 0) + 2;
      const step: string[] = [];
      for (const line of lines.slice(at + 1)) {
        if (line.trim() !== "" && (/^\s*/.exec(line)?.[0].length ?? 0) < indent) break;
        step.push(line);
      }
      expect(step.some((line) => /^\s*persist-credentials:\s*false\s*$/.test(line))).toBe(true);
    }
  });

  it("ignores reusable workflow callers, step-level timeouts, and block scalars when parsing workflow jobs", () => {
    const jobs = parseWorkflowJobs(`
name: Example
jobs:
  step-only-timeout:
    runs-on: ubuntu-latest
    steps:
      - name: Run
        timeout-minutes: 5
        run: |
          echo "timeout-minutes: 10"
  reusable-caller:
    uses: ./.github/workflows/other.yml
  valid-job:
    if: >-
      github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    timeout-minutes: 5 # inline comment
`);
    expect(jobs).toEqual([
      { id: "step-only-timeout", hasRunsOn: true, timeoutMinutes: undefined },
      { id: "reusable-caller", hasRunsOn: false, timeoutMinutes: undefined },
      { id: "valid-job", hasRunsOn: true, timeoutMinutes: "5" },
    ]);
  });

  it("reads quoted job keys and refuses job keys it can't read", () => {
    expect(
      parseWorkflowJobs(`
jobs:
  a:
    runs-on: ubuntu-latest
  "b":
    runs-on: ubuntu-latest
    timeout-minutes: 5
`),
    ).toEqual([
      { id: "a", hasRunsOn: true, timeoutMinutes: undefined },
      { id: "b", hasRunsOn: true, timeoutMinutes: "5" },
    ]);
    expect(() =>
      parseWorkflowJobs(`
jobs:
  a:
    runs-on: ubuntu-latest
  ? b
  : runs-on: ubuntu-latest
`),
    ).toThrow("unrecognised workflow job key");
  });
});

describe("typecheck", () => {
  it("checks backend/convex/tsconfig.json as part of @tellfix/backend typecheck", () => {
    const scripts = manifest("backend").scripts ?? {};
    expect(scripts.typecheck).toContain("bun check -p tsconfig.json");
    expect(scripts.typecheck).toContain("bun check -p convex/tsconfig.json");
    expect(scripts["typecheck:convex"]).toBe("bun check -p convex/tsconfig.json");
  });
});

describe("Node version parity", () => {
  it("keeps Dockerfile, CI setup action, and @types/node on the same Node major version", () => {
    const dockerfileMajors = [...read("Dockerfile").matchAll(/^FROM\s+(?:--\S+\s+)*node:(\d+)\b/gm)].map((m) => m[1]);
    expect(dockerfileMajors.length).toBeGreaterThanOrEqual(2);

    const setupMatch = /^\s*node-version:\s*["']?(\d+)\b/m.exec(read(".github/actions/setup/action.yml"));
    expect(setupMatch).not.toBeNull();
    const ciMajor = setupMatch?.[1];

    const typesMatch = /^\s*["']?@types\/node["']?:\s*["']?[~^>=]*(\d+)\./m.exec(read("pnpm-workspace.yaml"));
    expect(typesMatch).not.toBeNull();
    const typesMajor = typesMatch?.[1];

    expect(ciMajor).toBeDefined();
    expect(typesMajor).toBe(ciMajor);
    for (const major of dockerfileMajors) {
      expect(major).toBe(ciMajor);
    }
  });
});

describe("git hooks", () => {
  // Git's mode in the index, not the file system's: Windows and core.fileMode=false lose the bit.
  it("tracks executable pre-commit and pre-push POSIX scripts with strict mode", () => {
    const modes = execFileSync("git", ["ls-files", "-s", "--", ".githooks", "scripts/install-githooks.sh"], {
      cwd: fileURLToPath(ROOT),
      encoding: "utf8",
    });
    for (const file of [".githooks/pre-commit", ".githooks/pre-push", "scripts/install-githooks.sh"]) {
      expect(modes, file).toMatch(new RegExp(`^100755 \\S+ 0\\t${file}$`, "m"));
      expect(read(file), file).toMatch(/^#!\/bin\/sh\n(#.*\n)*set -eu\n/);
    }
    expect(read(".githooks/pre-commit")).toMatch(/\npnpm lint\npnpm test:repo\n$/);
    expect(read(".githooks/pre-push")).toMatch(/\npnpm typecheck\n$/);
  });

  it("installs them from prepare, and only in a local checkout with no hooks of its own", () => {
    expect(manifest(".").scripts?.prepare).toBe("sh scripts/install-githooks.sh");
    const script = fileURLToPath(new URL("scripts/install-githooks.sh", ROOT));
    const dir = mkdtempSync(join(tmpdir(), "tellfix-hooks-"));
    const globalConfig = join(dir, "global.gitconfig");
    const repo = join(dir, "repo");
    // Nothing from the calling git leaks in: inside a hook (in a worktree, say) git
    // sets GIT_DIR, which would point every call here at this repository instead.
    const env = (extra: Record<string, string> = {}) => ({
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_") && key !== "CI")),
      GIT_CONFIG_GLOBAL: globalConfig,
      GIT_CONFIG_NOSYSTEM: "1",
      ...extra,
    });
    const prepare = (extra?: Record<string, string>) =>
      spawnSync("/bin/sh", [script], { cwd: repo, env: env(extra), encoding: "utf8" });
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, env: env(), encoding: "utf8" });
    const hooksPath = () => spawnSync("git", ["config", "--get", "core.hooksPath"], { cwd: repo, env: env(), encoding: "utf8" }).stdout.trim();
    try {
      writeFileSync(globalConfig, "");
      mkdirSync(repo);
      // No .git (a Docker build, a tarball): nothing to do.
      expect(prepare().status).toBe(0);

      git("init", "-q");
      for (const ci of ["true", "1"]) {
        expect(prepare({ CI: ci }).status).toBe(0);
        expect(hooksPath(), `CI=${ci}`).toBe("");
      }
      expect(prepare({ PATH: "" }).status).toBe(0);
      expect(hooksPath(), "without git").toBe("");

      // A hooksPath someone already set stays, and they're told how to switch.
      git("config", "--file", globalConfig, "core.hooksPath", "~/.git-hooks");
      const kept = prepare();
      expect(kept.status).toBe(0);
      expect(kept.stderr).toContain("core.hooksPath is already ~/.git-hooks");
      expect(hooksPath()).toBe("~/.git-hooks");
      writeFileSync(globalConfig, "");

      // So do hooks in .git/hooks, which a hooksPath would switch off; samples don't count.
      writeFileSync(join(repo, ".git/hooks/pre-commit"), "#!/bin/sh\n");
      expect(prepare().stderr).toContain("pre-commit would stop running");
      expect(hooksPath()).toBe("");
      rmSync(join(repo, ".git/hooks/pre-commit"));

      expect(prepare({ CI: "false" }).status).toBe(0);
      expect(hooksPath()).toBe(".githooks");
      const again = prepare();
      expect([again.status, again.stderr]).toEqual([0, ""]);
      expect(hooksPath()).toBe(".githooks");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("installs them from a worktree, whose .git is a file", () => {
    const script = fileURLToPath(new URL("scripts/install-githooks.sh", ROOT));
    const dir = mkdtempSync(join(tmpdir(), "tellfix-hooks-"));
    const env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_") && key !== "CI")),
      GIT_CONFIG_GLOBAL: join(dir, "global.gitconfig"),
      GIT_CONFIG_NOSYSTEM: "1",
    };
    const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8" });
    try {
      writeFileSync(join(dir, "global.gitconfig"), "");
      mkdirSync(join(dir, "main"));
      git(join(dir, "main"), "init", "-q");
      git(join(dir, "main"), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init");
      git(join(dir, "main"), "worktree", "add", "-q", join(dir, "wt"));
      expect(spawnSync("/bin/sh", [script], { cwd: join(dir, "wt"), env }).status).toBe(0);
      expect(git(join(dir, "main"), "config", "--get", "core.hooksPath").trim()).toBe(".githooks");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
