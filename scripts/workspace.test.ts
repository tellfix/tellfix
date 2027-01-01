// Rules about the workspace as a whole: what each package may depend on, what
// gets published, and that every setting the backend reads is documented.
// Run with `pnpm test:repo` (part of `pnpm verify`).
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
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
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

const ROOT = new URL("../", import.meta.url);
/** Rules on as errors in .oxlintrc.json today. */
const MIN_RULES_ON = 554;
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");
const manifest = (dir: string): Manifest => JSON.parse(read(`${dir}/package.json`));
const deps = (dir: string) => Object.keys(manifest(dir).dependencies ?? {});

/** Public package manifests. React Native is installed from a local tarball
 *  until its first release. Automatic publishing has a separate allowlist. */
const PUBLISHED = ["packages/web", "packages/cli", "mobile/react-native"];
const PRIVATE = [
  ...[
    "shared",
    "core",
    "react",
    "vue",
    "svelte",
    "angular",
    "server",
    "integrations",
    "import",
    "pricing",
    "replay",
    "vscode",
  ].map((name) => `packages/${name}`),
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
  it("keeps the npm packages installable without private dependencies", () => {
    expect(PUBLISHED.map((dir) => manifest(dir).name)).toEqual([
      "@tellfix/web",
      "@tellfix/cli",
      "@tellfix/react-native",
    ]);
    for (const dir of PUBLISHED) {
      const m = manifest(dir);
      expect(m.private, dir).toBeUndefined();
      // A published package can't depend on one that isn't: npm would fail to install it.
      for (const name of [...deps(dir), ...Object.keys(m.peerDependencies ?? {})])
        expect(name, dir).not.toMatch(/^@tellfix\//);
      // npm and jsDelivr link the package to its folder here, and ship its licence.
      expect(m.repository, dir).toEqual({
        type: "git",
        url: "git+https://github.com/tellfix/tellfix.git",
        directory: dir,
      });
      expect(m.license, dir).toBe("MIT");
      expect(m.files, dir).toContain("LICENSE");
      expect(readFileSync(new URL(`${dir}/LICENSE`, ROOT), "utf8"), dir).toMatch(/^MIT License\n/);
    }
    const all = execFileSync("git", ["ls-files", "package.json", "*/package.json"], {
      cwd: fileURLToPath(ROOT),
      encoding: "utf8",
    })
      .split("\n")
      .filter((file) => file !== "" && file !== "package.json" && !file.includes("node_modules"))
      .map((file) => file.replace(/\/package\.json$/, ""));
    // The browser test apps and Expo example install their SDK tarballs
    // with npm outside the workspace. They are private too.
    const apps = all.filter((dir) => dir.startsWith(FRAMEWORK_APPS) || dir === "mobile/react-native/example");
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
  it("shared has zero runtime dependencies", () => {
    expect(deps("packages/shared")).toEqual([]);
  });

  it("pricing is data and takes nothing but shared's types", () => {
    expect(deps("packages/pricing")).toEqual(["@tellfix/shared"]);
  });

  it("import is pure parser logic and takes nothing but shared's types", () => {
    expect(deps("packages/import")).toEqual(["@tellfix/shared"]);
  });

  it("the backend's Node build bundles every workspace package it imports", () => {
    // They resolve to TypeScript source, which `node dist/index.js` can't load.
    const workspace = deps("backend").filter((name) => manifest("backend").dependencies?.[name] === "workspace:*");
    const config = read("backend/tsup.config.ts");
    const bundled = [...(config.match(/noExternal:\s*\[([^\]]*)\]/)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map(
      (m) => m[1],
    );
    expect(workspace.length).toBeGreaterThan(0);
    expect(bundled.toSorted()).toEqual(workspace.toSorted());
  });

  it("core has no React", () => {
    const m = manifest("packages/core");
    expect([...deps("packages/core"), ...Object.keys(m.peerDependencies ?? {})]).not.toContain("react");
  });

  it("react takes React as a peer, so a host ends up with one copy", () => {
    expect(deps("packages/react")).not.toContain("react");
    expect(Object.keys(manifest("packages/react").peerDependencies ?? {})).toContain("react");
  });

  it("vue, svelte and angular take their framework as a peer, and web's init() as an argument, not a dependency", () => {
    const frameworks: Record<string, string[]> = {
      vue: ["vue"],
      svelte: ["svelte"],
      angular: ["@angular/common", "@angular/core"],
    };
    for (const [name, peers] of Object.entries(frameworks)) {
      const dir = `packages/${name}`;
      // Only core, for its types and the helpers in core/bindings: web
      // bundles these packages, so depending on web would be a cycle.
      expect(deps(dir), dir).toEqual(["@tellfix/core"]);
      expect(Object.keys(manifest(dir).peerDependencies ?? {}).toSorted(), dir).toEqual(peers);
      expect(read(`${dir}/src/index.ts`), dir).not.toMatch(/from "@tellfix\/web/);
    }
  });

  it("web bundles the browser packages, so a host installs only the libraries they use", () => {
    const m = manifest("packages/web") as Manifest & {
      devDependencies?: Record<string, string>;
      peerDependenciesMeta?: Record<string, { optional?: boolean }>;
    };
    expect(deps("packages/web").toSorted()).toEqual(["modern-screenshot", "rrweb"]);
    expect(Object.keys(m.peerDependencies ?? {}).toSorted()).toEqual([
      "@angular/common",
      "@angular/core",
      "react",
      "react-dom",
      "svelte",
      "vue",
    ]);
    // An app has the framework it is written in: npm installs no other. React
    // is not optional: the widget draws its own UI with it.
    const optional = Object.entries(m.peerDependenciesMeta ?? {}).flatMap(([name, meta]) =>
      meta.optional ? [name] : [],
    );
    expect(optional.toSorted()).toEqual(["@angular/common", "@angular/core", "svelte", "vue"]);
    const dev = Object.keys(m.devDependencies ?? {});
    expect(dev.filter((name) => name.startsWith("@tellfix/")).toSorted()).toEqual([
      "@tellfix/angular",
      "@tellfix/core",
      "@tellfix/react",
      "@tellfix/shared",
      "@tellfix/svelte",
      "@tellfix/vue",
      "@tellfix/widget",
    ]);
  });

  it("cli and integrations have no runtime dependencies beyond shared and the CLI's timeline, environment, crash and Sentry links", () => {
    // The CLI is published, so shared (bundled into dist/bin.js) is a dev dependency.
    expect(deps("packages/cli")).toEqual([]);
    expect(deps("packages/integrations").toSorted()).toEqual(["@tellfix/cli", "@tellfix/shared"]);
    // Integrations takes four Node-free modules from the CLI, so a ticket words a
    // request, where a report came from and an app's crash, and links a Sentry id,
    // as the CLI and the MCP server do; nothing else of it.
    const files = execFileSync("git", ["ls-files", "packages/integrations/src/*.ts"], {
      cwd: fileURLToPath(ROOT),
      encoding: "utf8",
    })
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
    expect(
      [...read("packages/cli/src/sentry.ts").matchAll(/^import (type )?.*from "([^"]+)"/gm)].map(
        (m) => `${m[1] ?? ""}${m[2]}`,
      ),
    ).toEqual(["type @tellfix/shared"]);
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

  it("cli imports only bundled @tellfix/import and @tellfix/shared at runtime, so the published CLI never needs them", () => {
    const files = execFileSync("git", ["ls-files", "packages/cli/src/*.ts"], {
      cwd: fileURLToPath(ROOT),
      encoding: "utf8",
    })
      .split("\n")
      .filter((file) => file !== "" && !file.endsWith(".test.ts") && !file.includes("/test/"));
    expect(files.length).toBeGreaterThan(10);
    const valueImports = files.flatMap((file) =>
      [...read(file).matchAll(/^(import|export)(?! type)[^;]*from "(@tellfix\/[^"]+)"/gm)]
        .filter((m) => m[2] !== "@tellfix/import" && m[2] !== "@tellfix/shared")
        .map((m) => `${file}: ${m[0]}`),
    );
    expect(valueImports).toEqual([]);
    expect(manifest("packages/cli").scripts?.build).toContain("bun build src/bin.ts --outfile dist/bin.js");
  });

  it("the VS Code extension bundles everything, and takes only Node-free modules from the CLI", () => {
    // It ships as one bundled file in a .vsix, so every package is a dev dependency.
    expect(deps("packages/vscode")).toEqual([]);
    const files = execFileSync("git", ["ls-files", "packages/vscode/src/*.ts"], {
      cwd: fileURLToPath(ROOT),
      encoding: "utf8",
    })
      .split("\n")
      .filter((file) => file !== "");
    const fromCli = new Set(
      files.flatMap((file) => [...read(file).matchAll(/from "(@tellfix\/cli[^"]*)"/g)].map((m) => m[1])),
    );
    expect(fromCli).toEqual(
      new Set([
        "@tellfix/cli/src/agent-prompt.ts",
        "@tellfix/cli/src/device-flow.ts",
        "@tellfix/cli/src/steps.ts",
        "@tellfix/cli/src/timeline.ts",
      ]),
    );
    // the device flow is the CLI's login too, so it reaches nothing but shared's types
    expect([...read("packages/cli/src/device-flow.ts").matchAll(/from "([^"]+)"/g)].map((m) => m[1])).toEqual([
      "@tellfix/shared",
    ]);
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
    const mit = [
      "widget",
      "extension",
      "integrations/segment",
      ...PUBLISHED,
      ...PRIVATE.filter((dir) => dir.startsWith("packages/")),
    ];
    for (const dir of mit) {
      expect(manifest(dir).license, dir).toBe("MIT");
      expect(read(`${dir}/LICENSE`), dir).toMatch(/^MIT License\n/);
    }
    for (const dir of ["integrations/shopify", "docs/examples"])
      expect(read(`${dir}/LICENSE`), dir).toMatch(/^MIT License\n/);
    // these two follow their platforms: WordPress plugins are GPL, Tag Manager templates Apache
    expect(read("integrations/wordpress/LICENSE")).toContain("GNU GENERAL PUBLIC LICENSE");
    expect(read("integrations/gtm/LICENSE")).toContain("Apache License");
  });
});

describe("the site", () => {
  it("lives in its own repository, and nothing here reads it", () => {
    // tellfix.app is not part of this workspace: no file may reach for a
    // folder beside this repository.
    const names = spawnSync(
      "git",
      [
        "grep",
        "-n",
        "-I",
        "-E",
        "(^|[^[:alnum:]_./-])marketing/|tellfix-landing",
        "--",
        ".",
        ":!scripts/workspace.test.ts",
      ],
      {
        cwd: fileURLToPath(ROOT),
        encoding: "utf8",
      },
    );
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

describe("docs/mcp-registry/server.json", () => {
  it("links this repository, so MCP catalogs can show the source", () => {
    const server = JSON.parse(read("docs/mcp-registry/server.json"));
    expect(server.repository).toEqual({ url: "https://github.com/tellfix/tellfix", source: "github" });
    expect(server.remotes).toEqual([{ type: "streamable-http", url: "https://app.tellfix.app/mcp" }]);
  });
});

describe("lint", () => {
  it("is switched off only for one line at a time, with a reason", () => {
    const source = execFileSync("git", ["ls-files", "*.ts", "*.tsx", "*.js", "*.mjs"], {
      cwd: fileURLToPath(ROOT),
      encoding: "utf8",
    })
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
    expect(
      migrateRefusal({ CI: "true", GITHUB_REF: "refs/heads/feature", DATABASE_URL: "postgres://db" }),
    ).not.toBeNull();
    expect(JSON.parse(read("backend/package.json")).scripts["deploy:migrate"]).toBe(
      "node ../scripts/guards.mjs migrate && drizzle-kit migrate",
    );
  });

  it("lets the deploy gate decide whether skipped framework tests allow a release", () => {
    const jobs = parseWorkflowWiring(read(".github/workflows/ci.yml"));
    for (const [id, gate, output] of [
      ["deploy-app", "changes", "app"],
      ["release-cli", "cli-pending", "pending"],
    ] as const) {
      const job = jobs.find((j) => j.id === id);
      expect(job?.needs).toEqual(["deploy-gate", gate]);
      // Without an explicit status function, Actions applies success() to the
      // entire dependency chain, including the optional frameworks job.
      const condition = job?.if?.match(/\$\{\{(.+)\}\}/s)?.[1]?.trim();
      expect(condition?.split(/\s*&&\s*/)).toEqual([
        "!cancelled()",
        "needs.deploy-gate.result == 'success'",
        `needs.${gate}.result == 'success'`,
        `needs.${gate}.outputs.${output} == 'true'`,
        "vars.CLOUDFLARE_ACCOUNT_ID != ''",
      ]);
    }
    const publishNpm = jobs.find((j) => j.id === "publish-npm");
    expect(publishNpm?.needs).toEqual(["deploy-gate", "npm-pending"]);
    const publishCondition = publishNpm?.if?.match(/\$\{\{(.+)\}\}/s)?.[1]?.trim();
    expect(publishCondition?.split(/\s*&&\s*/)).toEqual([
      "!cancelled()",
      "needs.deploy-gate.result == 'success'",
      "needs.npm-pending.result == 'success'",
      "needs.npm-pending.outputs.pending == 'true'",
      "github.repository == 'tellfix/tellfix'",
    ]);
  });

  it("checks whether the standalone CLI version is pending on every push to main", () => {
    const job = parseWorkflowWiring(read(".github/workflows/ci.yml")).find((j) => j.id === "cli-pending");
    expect(job?.if).toBe("github.event_name != 'pull_request' && github.ref == 'refs/heads/main'");
    expect(job?.text).not.toMatch(/paths-filter|id-token|secrets\./);

    const script = job?.steps.find((step) => step.run)?.run?.replace(/^[|>][+-]?\n/, "") ?? "";
    expect(script.trim()).not.toBe("");
    const { version } = manifest("packages/cli");
    const dir = mkdtempSync(join(tmpdir(), "tellfix-cli-pending-"));
    try {
      // tellfix.app, as curl sees it: SHA256SUMS' status, and what /cli/latest says ("" is an error).
      writeFileSync(
        join(dir, "curl"),
        `#!/bin/sh
for url; do :; done
case "$url" in
  "https://tellfix.app/cli/v${version}/SHA256SUMS?run=7") printf '%s' "$SUMS" ;;
  "https://tellfix.app/cli/latest?run=7") [ -n "$LATEST" ] || exit 22; echo "$LATEST" ;;
  *) echo "unexpected $url" >&2; exit 2 ;;
esac
`,
        { mode: 0o755 },
      );
      const output = join(dir, "output");
      const probe = (event: string, sums: string, latest: string) => {
        writeFileSync(output, "");
        // Actions runs a step's script with `bash -e`
        const ran = spawnSync("bash", ["-e", "-c", script], {
          cwd: fileURLToPath(ROOT),
          env: {
            PATH: `${dir}:${process.env.PATH}`,
            EVENT_NAME: event,
            GITHUB_OUTPUT: output,
            GITHUB_RUN_ID: "7",
            SUMS: sums,
            LATEST: latest,
          },
          encoding: "utf8",
        });
        return ran.status === 0 ? readFileSync(output, "utf8").trim() : "failed";
      };
      expect(probe("push", "404", "0.0.1")).toBe("pending=true");
      expect(probe("push", "200", version)).toBe("pending=false");
      // a rerun of an older release
      expect(probe("push", "200", "999.0.0")).toBe("pending=false");
      // uploaded, but the release stopped before it moved latest
      expect(probe("push", "200", "0.0.1")).toBe("pending=true");
      // tellfix.app not answering is not an answer
      expect(probe("push", "503", version)).toBe("failed");
      expect(probe("push", "200", "")).toBe("failed");
      expect(probe("workflow_dispatch", "200", version)).toBe("pending=true");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("emits release-cli outputs.new for brand-new and resumed releases and gates cli-live on it", () => {
    const jobs = parseWorkflowWiring(read(".github/workflows/ci.yml"));
    const releaseCli = jobs.find((j) => j.id === "release-cli");
    expect(releaseCli?.outputs.get("new")).toBe("${{ steps.version.outputs.new }}");

    const script = releaseCli?.steps.find((step) => step.id === "version")?.run?.replace(/^[|>][+-]?\n/, "") ?? "";
    expect(script.trim()).not.toBe("");
    const { version } = manifest("packages/cli");
    const dir = mkdtempSync(join(tmpdir(), "tellfix-release-cli-"));
    try {
      // tellfix.app, as curl sees it: SHA256SUMS' status, and what /cli/latest says ("" is an error).
      writeFileSync(
        join(dir, "curl"),
        `#!/bin/sh
for url; do :; done
case "$url" in
  "https://tellfix.app/cli/v${version}/SHA256SUMS?run=7") printf '%s' "$SUMS" ;;
  "https://tellfix.app/cli/latest?run=7") [ -n "$LATEST" ] || exit 22; echo "$LATEST" ;;
  *) echo "unexpected $url" >&2; exit 2 ;;
esac
`,
        { mode: 0o755 },
      );
      const output = join(dir, "output");
      const probe = (sums: string, latest: string) => {
        writeFileSync(output, "");
        // Actions runs a step's script with `bash -e`
        const ran = spawnSync("bash", ["-e", "-c", script], {
          cwd: fileURLToPath(ROOT),
          env: {
            PATH: `${dir}:${process.env.PATH}`,
            GITHUB_OUTPUT: output,
            GITHUB_RUN_ID: "7",
            SUMS: sums,
            LATEST: latest,
          },
          encoding: "utf8",
        });
        return ran.status === 0 ? readFileSync(output, "utf8").trim() : "failed";
      };
      expect(probe("404", "0.0.1")).toBe("new=true");
      expect(probe("200", version)).toBe("new=false");
      // a rerun of an older release
      expect(probe("200", "999.0.0")).toBe("new=false");
      // uploaded, but the release stopped before it moved latest
      expect(probe("200", "0.0.1")).toBe("new=true");
      // tellfix.app not answering is not an answer
      expect(probe("503", version)).toBe("failed");
      expect(probe("200", "")).toBe("failed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    const cliLive = jobs.find((j) => j.id === "cli-live");
    expect(cliLive?.needs).toEqual(["release-cli"]);
    const condition = cliLive?.if?.match(/\$\{\{(.+)\}\}/s)?.[1]?.trim();
    expect(condition?.split(/\s*&&\s*/)).toEqual([
      "!cancelled()",
      "needs.release-cli.result == 'success'",
      "(needs.release-cli.outputs.new == 'true' || github.event_name == 'workflow_dispatch')",
    ]);
  });

  it("runs pr-gate on every labelled pull request and validates required and path-filtered job results", () => {
    const jobs = parseWorkflowWiring(read(".github/workflows/ci.yml"));
    const prGate = jobs.find((j) => j.id === "pr-gate");
    const requiredJobs = ["scope", "checks"] as const;
    const filteredJobs = ["test", "build", "docker", "wordpress", "e2e", "frameworks"] as const;
    const allJobs = [...requiredJobs, ...filteredJobs];

    expect(prGate?.needs).toEqual(allJobs);
    const condition = prGate?.if?.match(/\$\{\{(.+)\}\}/s)?.[1]?.trim();
    expect(condition?.split(/\s*&&\s*/)).toEqual([
      "!cancelled()",
      "github.event_name == 'pull_request'",
      "contains(github.event.pull_request.labels.*.name, 'ci')",
      "(github.event.action != 'labeled' || github.event.label.name == 'ci')",
    ]);

    // Lightweight gate: one script step, no checkout or external actions.
    expect(prGate?.steps).toHaveLength(1);
    const step = prGate?.steps[0];
    expect(step?.uses).toBeUndefined();
    for (const job of allJobs) {
      expect(step?.env.get(job.toUpperCase())).toBe(`\${{ needs.${job}.result }}`);
    }

    const script = step?.run?.replace(/^[|>][+-]?\n/, "") ?? "";
    expect(script.trim()).not.toBe("");
    const runGate = (results: Record<string, string>) =>
      spawnSync("sh", ["-c", script], {
        env: {
          PATH: process.env.PATH,
          ...Object.fromEntries(Object.entries(results).map(([k, v]) => [k.toUpperCase(), v])),
        },
        encoding: "utf8",
      });

    const allSuccess = Object.fromEntries(allJobs.map((job) => [job, "success"]));
    expect(runGate(allSuccess).status).toBe(0);

    const docsOnly = {
      ...Object.fromEntries(requiredJobs.map((job) => [job, "success"])),
      ...Object.fromEntries(filteredJobs.map((job) => [job, "skipped"])),
    };
    expect(runGate(docsOnly).status).toBe(0);

    for (const job of requiredJobs) {
      for (const badResult of ["failure", "skipped", "cancelled"]) {
        const res = runGate({ ...allSuccess, [job]: badResult });
        expect(res.status).not.toBe(0);
        expect(res.stdout).toContain(`'${job}'`);
      }
    }

    for (const job of filteredJobs) {
      for (const badResult of ["failure", "cancelled"]) {
        const res = runGate({ ...allSuccess, [job]: badResult });
        expect(res.status).not.toBe(0);
        expect(res.stdout).toContain(`'${job}'`);
      }
    }
  });

  it("runs nothing on a pull request without the ci label", () => {
    const labelled =
      "contains(github.event.pull_request.labels.*.name, 'ci') && (github.event.action != 'labeled' || github.event.label.name == 'ci')";
    const cancelsOlderRuns =
      /^concurrency:\n(?: {2}#.*\n)* {2}group: .*github\.ref \}\}-\$\{\{ contains\(github\.event\.pull_request\.labels\.\*\.name, 'ci'\) && \(github\.event\.action != 'labeled' \|\| github\.event\.label\.name == 'ci'\) \}\}\n {2}cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m;
    const files = execFileSync("git", ["ls-files", ".github/workflows/*.yml", ".github/workflows/*.yaml"], {
      cwd: fileURLToPath(ROOT),
      encoding: "utf8",
    })
      .split("\n")
      .filter((file) => file !== "" && /^ {2}pull_request:/m.test(read(file)));
    expect(files).toContain(".github/workflows/ci.yml");
    expect(files).toContain(".github/workflows/safari.yml");
    const offences = files.flatMap((file) => {
      const source = read(file);
      const jobs = parseWorkflowWiring(source);
      expect(jobs.length).toBeGreaterThan(0);
      const waits = (job: WorkflowJobWiring): boolean => {
        const condition = job.if ?? "";
        if (condition.includes(labelled) || condition.includes("github.event_name != 'pull_request' &&")) return true;
        const needed = job.needs.flatMap((id) => jobs.find((j) => j.id === id) ?? []);
        // A job is skipped with the job it needs, unless its own condition has
        // a status function. Then it has to ask for that job's success.
        return /\b(?:always|cancelled|failure)\(\)/.test(condition)
          ? needed.some(
              (n) =>
                waits(n) &&
                condition.includes(`needs.${n.id}.result == 'success'`) &&
                !condition.includes(`needs.${n.id}.result == 'skipped'`),
            )
          : needed.some(waits);
      };
      // A job that another label skips still reports a check on the commit, and
      // the newest check of a name is the one shown: a failure would read as
      // skipped. GitHub never evaluates a skipped job's name, so one written as
      // an expression only reads as the job's name when the job ran. A matrix
      // job's checks differ already: skipped, it is never expanded.
      const hidesResult = (job: WorkflowJobWiring): boolean =>
        (job.if ?? "").includes(labelled) &&
        job.id !== "scope" && // pr-gate fails with it
        !/^ {4}strategy:/m.test(job.text) &&
        !job.text.includes(`    name: \${{ github.event_name && '${job.id}' }}`);
      return [
        // Without `labeled`, putting the label on would start nothing.
        ...(/^ {2}pull_request:\n {4}types: \[opened, synchronize, reopened, labeled\]$/m.test(source)
          ? []
          : [`${file}: pull_request types`]),
        // A new push stops the last one's checks. Pushing and labelling at once
        // starts two runs: in one group, the push's could cancel the label's
        // and skip everything itself.
        ...(cancelsOlderRuns.test(source) ? [] : [`${file}: concurrency`]),
        ...jobs.filter((job) => !waits(job)).map((job) => `${file}: jobs.${job.id}`),
        ...jobs.filter(hidesResult).map((job) => `${file}: jobs.${job.id} name`),
      ];
    });
    expect(offences).toEqual([]);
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
    expect(job.slice(migrate)).toMatch(
      /^\s*run: .*\n\s*env:\n(?:\s*#.*\n)*\s*DATABASE_URL: \$\{\{ secrets\.DATABASE_URL \}\}/,
    );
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

  it("never leaves a lint rule at warn and fails lint on warnings", () => {
    const config = JSON.parse(read(".oxlintrc.json")) as LintConfig;
    const all = [
      ...Object.entries(config.categories ?? {}).map(([category, v]) => [`category ${category}`, v] as const),
      ...Object.entries(config.rules),
      ...(config.overrides ?? []).flatMap((override) => Object.entries(override.rules ?? {})),
    ];
    expect(all.filter(([, v]) => severity(v) === "warn").map(([name]) => name)).toEqual([]);
    expect((JSON.parse(read("package.json")) as Manifest).scripts?.lint).toMatch(/\s--deny-warnings(\s|$)/);
  });
});

type WorkflowJob = {
  id: string;
  hasRunsOn: boolean;
  timeoutMinutes: string | undefined;
  hasMatrix: boolean;
  failFast: string | undefined;
};

function parseWorkflowJobs(source: string): WorkflowJob[] {
  const jobs: WorkflowJob[] = [];
  let inJobs = false;
  let jobIndent: number | undefined;
  let propIndent: number | undefined;
  let inStrategy = false;
  let strategyIndent: number | undefined;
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
      current = {
        id: match[2] ?? "",
        hasRunsOn: false,
        timeoutMinutes: undefined,
        hasMatrix: false,
        failFast: undefined,
      };
      jobs.push(current);
      propIndent = undefined;
      inStrategy = false;
      strategyIndent = undefined;
      continue;
    }

    if (!current || indent < jobIndent) continue;
    if (propIndent === undefined) propIndent = indent;

    if (indent === propIndent) {
      inStrategy = /^strategy:\s*(?:#.*)?$/.test(trimmed);
      strategyIndent = undefined;
      if (/^runs-on:(?:\s|$)/.test(trimmed)) current.hasRunsOn = true;
      const timeout = /^timeout-minutes:\s*(.*)$/.exec(trimmed);
      if (timeout) {
        current.timeoutMinutes = (timeout[1] ?? "").replace(/\s+#.*$/, "").trim();
      }
    } else if (inStrategy && indent > propIndent) {
      if (strategyIndent === undefined) strategyIndent = indent;
      if (indent === strategyIndent) {
        if (/^matrix:(?:\s|$)/.test(trimmed)) current.hasMatrix = true;
        const failFast = /^fail-fast:\s*(.*)$/.exec(trimmed);
        if (failFast) {
          current.failFast = (failFast[1] ?? "").replace(/\s+#.*$/, "").trim();
        }
      }
    }

    if (/:\s*[|>][+-]?\d*(?:\s+#.*)?$/.test(trimmed)) {
      blockIndent = indent;
    }
  }

  return jobs;
}

const EXACT_NPM_SPEC = /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+@\d+\.\d+\.\d+$/i;

function findWorkflowNpmInstallOffences(file: string, content: string): { checked: number; offences: string[] } {
  let checked = 0;
  const offences: string[] = [];

  for (const [index, rawLine] of content.split("\n").entries()) {
    const trimmed = rawLine.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const withoutComment = rawLine.replace(/\s+#.*$/, "");

    for (const segment of withoutComment.split(/&&|\|\||[;|]/)) {
      const match = /\bnpm\s+(?:install|i)\b(.*)$/.exec(segment);
      if (!match) continue;
      checked += 1;
      const lineNo = index + 1;
      const tokens = (match[1] ?? "")
        .trim()
        .split(/\s+/)
        .filter((token) => token !== "");
      const flags: string[] = [];
      const specs: string[] = [];
      let endOfFlags = false;

      for (const token of tokens) {
        if (!endOfFlags && token === "--") {
          endOfFlags = true;
          continue;
        }
        if (!endOfFlags && token.startsWith("-")) {
          flags.push(token);
        } else {
          specs.push(token.replace(/^["']|["']$/g, ""));
        }
      }

      const isGlobal = flags.some(
        (flag) => flag === "--global" || flag === "--location=global" || /^-[A-Za-z]*g[A-Za-z]*$/.test(flag),
      );
      const hasIgnoreScripts = flags.some((flag) => flag === "--ignore-scripts" || flag === "--ignore-scripts=true");

      if (isGlobal && !hasIgnoreScripts) {
        offences.push(`${file}:${lineNo}: global npm install must pass --ignore-scripts`);
      }
      if (isGlobal && specs.length === 0) {
        offences.push(`${file}:${lineNo}: global npm install is missing a pinned package specifier`);
      }
      for (const spec of specs) {
        if (!EXACT_NPM_SPEC.test(spec)) {
          offences.push(`${file}:${lineNo}: unpinned npm install specifier "${spec}"`);
        }
      }
    }
  }

  return { checked, offences };
}

const PINNED_DOCKER_IMAGE = /^[^\s@]+@sha256:[0-9a-f]{64}$/;
const DOCKER_RUN_VALUE_FLAGS = new Set([
  "-c",
  "-e",
  "-h",
  "-l",
  "-m",
  "-p",
  "-u",
  "-v",
  "-w",
  "--add-host",
  "--cap-add",
  "--cap-drop",
  "--cidfile",
  "--cpus",
  "--device",
  "--entrypoint",
  "--env",
  "--env-file",
  "--gpus",
  "--health-cmd",
  "--health-interval",
  "--health-retries",
  "--health-start-period",
  "--health-timeout",
  "--hostname",
  "--ipc",
  "--label",
  "--log-driver",
  "--log-opt",
  "--memory",
  "--mount",
  "--name",
  "--network",
  "--pid",
  "--platform",
  "--publish",
  "--pull",
  "--restart",
  "--security-opt",
  "--shm-size",
  "--tmpfs",
  "--ulimit",
  "--user",
  "--uts",
  "--volume",
  "--workdir",
]);

function joinContinuedLines(content: string): { lineNo: number; text: string }[] {
  const result: { lineNo: number; text: string }[] = [];
  let current: { lineNo: number; text: string } | undefined;

  for (const [index, rawLine] of content.split("\n").entries()) {
    const trimmedRight = rawLine.trimEnd();
    const isComment = current === undefined && trimmedRight.trimStart().startsWith("#");
    const continues = !isComment && trimmedRight.endsWith("\\");
    const piece = continues ? trimmedRight.slice(0, -1) : trimmedRight;

    if (current) {
      current.text += ` ${piece.trimStart()}`;
    } else {
      current = { lineNo: index + 1, text: piece };
    }

    if (!continues) {
      result.push(current);
      current = undefined;
    }
  }
  if (current) result.push(current);
  return result;
}

function parseDockerfileFrom(argsText: string): { image?: string; alias?: string } {
  const tokens = argsText
    .replace(/\s+#.*$/, "")
    .trim()
    .split(/\s+/)
    .filter((token) => token !== "");
  let image: string | undefined;
  let alias: string | undefined;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] ?? "";
    if (!image && !token.startsWith("--")) {
      image = token;
    } else if (token.toLowerCase() === "as" && tokens[i + 1]) {
      alias = (tokens[i + 1] ?? "").toLowerCase();
    }
  }
  return { image, alias };
}

function extractDockerRunImage(argsText: string): string | undefined {
  const tokens = argsText
    .trim()
    .split(/\s+/)
    .filter((token) => token !== "");

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] ?? "";
    if (token === "--") return tokens[i + 1]?.replace(/^["']|["']$/g, "");
    if (token.startsWith("-")) {
      if (!token.includes("=") && DOCKER_RUN_VALUE_FLAGS.has(token)) {
        i += 1;
      }
      continue;
    }
    if (/^["']?\$/.test(token)) continue;
    return token.replace(/^["']|["']$/g, "");
  }
  return undefined;
}

function findDockerImageDigestOffences(file: string, content: string): { refs: string[]; offences: string[] } {
  const refs: string[] = [];
  const offences: string[] = [];

  const checkImage = (lineNo: number, rawRef: string) => {
    const ref = rawRef
      .replace(/\s+#.*$/, "")
      .trim()
      .replace(/^["']|["']$/g, "");
    if (ref === "" || ref.startsWith("tellfix-ci-")) return;
    refs.push(ref);
    if (!PINNED_DOCKER_IMAGE.test(ref)) {
      offences.push(`${file}:${lineNo}: unpinned Docker image "${ref}"`);
    }
  };

  if (/(?:^|\/)Dockerfile(?:\.[^/]+)?$/.test(file)) {
    const stages = new Set<string>(["scratch"]);
    for (const [index, rawLine] of content.split("\n").entries()) {
      const match = /^\s*FROM\s+(.+)$/i.exec(rawLine);
      if (!match?.[1]) continue;
      const { image, alias } = parseDockerfileFrom(match[1]);
      if (image && !stages.has(image.toLowerCase())) {
        checkImage(index + 1, image);
      }
      if (alias) stages.add(alias);
    }
    return { refs, offences };
  }

  if (/(?:^|\/)(?:docker-)?compose(?:\.[^/]+)?\.ya?ml$/.test(file)) {
    for (const [index, rawLine] of content.split("\n").entries()) {
      const match = /^\s*image:\s*(.+)$/.exec(rawLine);
      if (match?.[1]) checkImage(index + 1, match[1]);
    }
    return { refs, offences };
  }

  for (const { lineNo, text } of joinContinuedLines(content)) {
    const trimmed = text.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;

    // `container: node:24` is the short form of a job's `container.image`.
    const imageMatch = /^\s*(?:image|container):\s*(.+)$/.exec(text);
    if (imageMatch?.[1]) {
      checkImage(lineNo, imageMatch[1]);
      continue;
    }

    const command = trimmed.replace(/^(?:-\s+)?run:\s*["']?/, "");
    const runMatch = /(?:^|(?:&&|\|\||[;|(`!]|\$\(|\b(?:if|then|do|else))\s*)docker\s+run\s+(.*)$/.exec(command);
    if (!runMatch?.[1]) continue;
    const image = extractDockerRunImage(runMatch[1]);
    if (image) checkImage(lineNo, image);
  }

  return { refs, offences };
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
          const ref = (match[1] ?? "")
            .replace(/\s+#.*$/, "")
            .trim()
            .replace(/^["']|["']$/g, "");
          if (ref.startsWith("./")) return [];
          external += 1;
          return /^[^@\s]+@[0-9a-f]{40}$/.test(ref) ? [] : [`${file}:${i + 1}: ${ref}`];
        }),
    );
    expect(external).toBeGreaterThan(0);
    expect(offences).toEqual([]);
  });

  it("pins every workflow npm install to an exact X.Y.Z version and disables scripts on global installs", () => {
    const files = execFileSync("git", ["ls-files", ".github/*.yml", ".github/*.yaml"], {
      cwd: fileURLToPath(ROOT),
      encoding: "utf8",
    })
      .split("\n")
      .filter((file) => file !== "");
    expect(files.length).toBeGreaterThanOrEqual(3);

    let checked = 0;
    const offences: string[] = [];
    for (const file of files) {
      const result = findWorkflowNpmInstallOffences(file, read(file));
      checked += result.checked;
      offences.push(...result.offences);
    }
    expect(checked).toBeGreaterThan(0);
    expect(offences).toEqual([]);

    // Prove the guardrail catches floating ranges, missing pins, and global installs without --ignore-scripts.
    expect(findWorkflowNpmInstallOffences("test.yml", "npm install --global npm@^11.5.1").offences).toEqual([
      "test.yml:1: global npm install must pass --ignore-scripts",
      'test.yml:1: unpinned npm install specifier "npm@^11.5.1"',
    ]);
    expect(findWorkflowNpmInstallOffences("test.yml", "npm i -g --ignore-scripts npm@~11.5.1").offences).toEqual([
      'test.yml:1: unpinned npm install specifier "npm@~11.5.1"',
    ]);
    expect(findWorkflowNpmInstallOffences("test.yml", "npm install --global --ignore-scripts npm@*").offences).toEqual([
      'test.yml:1: unpinned npm install specifier "npm@*"',
    ]);
    expect(
      findWorkflowNpmInstallOffences("test.yml", "npm install --global --ignore-scripts npm@latest").offences,
    ).toEqual(['test.yml:1: unpinned npm install specifier "npm@latest"']);
    expect(findWorkflowNpmInstallOffences("test.yml", "npm install --global --ignore-scripts npm").offences).toEqual([
      'test.yml:1: unpinned npm install specifier "npm"',
    ]);
    expect(findWorkflowNpmInstallOffences("test.yml", "npm install --global npm@11.5.1").offences).toEqual([
      "test.yml:1: global npm install must pass --ignore-scripts",
    ]);
    expect(
      findWorkflowNpmInstallOffences("test.yml", "npm install --global --ignore-scripts @tellfix/cli@1.2.3").offences,
    ).toEqual([]);
    expect(findWorkflowNpmInstallOffences("test.yml", "# npm install --global npm@^11.5.1").offences).toEqual([]);
  });

  it("pins every external Docker image to a SHA-256 digest and keeps postgres digests aligned", () => {
    const files = execFileSync(
      "git",
      [
        "ls-files",
        "Dockerfile",
        "**/Dockerfile",
        "compose*.yml",
        "compose*.yaml",
        "**/docker-compose*.yml",
        "**/docker-compose*.yaml",
        ".github/*.yml",
        ".github/*.yaml",
      ],
      {
        cwd: fileURLToPath(ROOT),
        encoding: "utf8",
      },
    )
      .split("\n")
      .filter((file) => file !== "");
    expect(files).toEqual(
      expect.arrayContaining([
        "Dockerfile",
        "compose.yaml",
        "backend/docker-compose.yml",
        ".github/actions/postgres/action.yml",
        ".github/workflows/ci.yml",
        ".github/workflows/cli-install.yml",
      ]),
    );

    const refs: string[] = [];
    const offences: string[] = [];
    for (const file of files) {
      const result = findDockerImageDigestOffences(file, read(file));
      refs.push(...result.refs);
      offences.push(...result.offences);
    }
    expect(refs.length).toBeGreaterThanOrEqual(8);
    expect(offences).toEqual([]);

    // Dependabot updates only the compose files' digest: copy it to the others.
    const postgresRefs = refs.filter((ref) => ref.startsWith("postgres:17-alpine@"));
    expect(postgresRefs.length).toBeGreaterThanOrEqual(4);
    expect(new Set(postgresRefs).size).toBe(1);

    const validDigest = `sha256:${"a".repeat(64)}`;
    expect(findDockerImageDigestOffences("Dockerfile", "FROM node:24-slim AS base").offences).toEqual([
      'Dockerfile:1: unpinned Docker image "node:24-slim"',
    ]);
    expect(findDockerImageDigestOffences("Dockerfile", "FROM node:24-slim@sha256:deadbeef AS base").offences).toEqual([
      'Dockerfile:1: unpinned Docker image "node:24-slim@sha256:deadbeef"',
    ]);
    expect(
      findDockerImageDigestOffences("Dockerfile", `FROM node:24-slim@${validDigest} AS base\nFROM base AS build`)
        .offences,
    ).toEqual([]);
    expect(findDockerImageDigestOffences("compose.yaml", "  db:\n    image: postgres:17-alpine").offences).toEqual([
      'compose.yaml:2: unpinned Docker image "postgres:17-alpine"',
    ]);
    expect(
      findDockerImageDigestOffences("compose.yaml", `  db:\n    image: postgres:17-alpine@${validDigest}`).offences,
    ).toEqual([]);
    expect(
      findDockerImageDigestOffences(".github/workflows/test.yml", 'docker run --rm "${docker_args[@]}" alpine:3 sh')
        .offences,
    ).toEqual(['.github/workflows/test.yml:1: unpinned Docker image "alpine:3"']);
    for (const line of [
      "      - run: docker run --rm alpine:3 sh",
      "        run: docker run --rm alpine:3 sh",
      "          if ! docker run --rm alpine:3 true; then",
      "    container: alpine:3",
      "          (docker run -d --name x \\\n            alpine:3 sleep 1 &)",
    ]) {
      expect(findDockerImageDigestOffences(".github/workflows/test.yml", line).offences).toEqual([
        '.github/workflows/test.yml:1: unpinned Docker image "alpine:3"',
      ]);
    }
    expect(
      findDockerImageDigestOffences(
        ".github/workflows/test.yml",
        `docker run --rm --network ci -e FOO=1 tellfix-ci-api:test\ndocker run --rm alpine:3@${validDigest} sh`,
      ).offences,
    ).toEqual([]);
  });

  it("lets Dependabot update the pinned Docker images, but never to a new major", () => {
    const updates = read(".github/dependabot.yml")
      .replace(/^\s*#.*\n/gm, "")
      .split(/^ {2}- (?=package-ecosystem: )/m)
      .slice(1);
    const update = (ecosystem: string) => {
      const found = updates.filter((u) => u.startsWith(`package-ecosystem: ${ecosystem}\n`));
      expect(found).toHaveLength(1);
      return found[0] ?? "";
    };
    // `docker` fails on a directory with no Dockerfile and never reads a compose file.
    expect(update("docker")).toContain("\n    directory: /\n");
    expect(update("docker-compose")).toContain("\n    directories:\n      - /\n      - /backend\n");
    for (const ecosystem of ["docker", "docker-compose"]) {
      expect(update(ecosystem)).toContain(
        '\n    ignore:\n      - dependency-name: "*"\n        update-types:\n          - version-update:semver-major\n',
      );
    }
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

  it("sets fail-fast: false on every matrix workflow job", () => {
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
        if (!job.hasMatrix) return [];
        checked.push(`${file}: jobs.${job.id}`);
        return job.failFast === "false" ? [] : [`${file}: jobs.${job.id} (fail-fast: ${job.failFast ?? "missing"})`];
      }),
    );
    expect(checked).toEqual(
      expect.arrayContaining([
        ".github/workflows/ci.yml: jobs.wordpress",
        ".github/workflows/cli-install.yml: jobs.install",
        ".github/workflows/wordpress.yml: jobs.verify",
      ]),
    );
    expect(offences).toEqual([]);
  });

  it("names the macOS version its jobs run on, so a new image can't change Xcode under them", () => {
    const workflows = readdirSync(new URL(".github/workflows/", ROOT)).filter((file) => /\.ya?ml$/.test(file));
    expect(workflows).toContain("safari.yml");
    const floating = workflows.filter((file) =>
      /\bmacos-latest\b/.test(read(`.github/workflows/${file}`).replace(/(^|\s)#.*$/gm, "")),
    );
    expect(floating).toEqual([]);
  });

  it("enables Cosign signature verification on Alpine live install legs", () => {
    const installSection = read(".github/workflows/cli-install.yml").split("\n  install:\n")[1];
    expect(installSection).toBeDefined();
    const stepsSection = installSection?.split("\n    steps:\n")[1];
    expect(stepsSection).toBeDefined();

    const steps: string[] = [];
    let current: string[] | undefined;
    for (const line of (stepsSection ?? "").split("\n")) {
      if (/^ {6}- /.test(line)) {
        if (current) steps.push(current.join("\n"));
        current = [line];
      } else if (current) {
        current.push(line);
      }
    }
    if (current) steps.push(current.join("\n"));

    const cosignStep = steps.find((step) => /uses:\s*sigstore\/cosign-installer@/.test(step));
    expect(cosignStep).toBeDefined();
    expect(cosignStep).toMatch(/^\s*-\s+if:\s*inputs\.site != ''\s*$/m);
    expect(cosignStep).not.toContain("matrix.alpine");

    const requireSigStep = steps.find((step) => step.includes("TELLFIX_REQUIRE_SIGNATURE=1"));
    expect(requireSigStep).toBeDefined();
    expect(requireSigStep).toMatch(/^\s*-\s+if:\s*inputs\.site != ''\s*$/m);
    expect(requireSigStep).not.toContain("matrix.alpine");

    const alpineStep = steps.find((step) => /^\s*-\s+if:\s*matrix\.alpine\s*$/m.test(step));
    expect(alpineStep).toBeDefined();
    expect(alpineStep).toContain("-e TELLFIX_REQUIRE_SIGNATURE");
    expect(alpineStep).toContain("command -v cosign");
    expect(alpineStep).toContain(":/usr/local/bin/cosign:ro");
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

  it("sets persist-credentials: false on every workflow actions/checkout step", () => {
    const files = execFileSync("git", ["ls-files", ".github/workflows/*.yml", ".github/workflows/*.yaml"], {
      cwd: fileURLToPath(ROOT),
      encoding: "utf8",
    })
      .split("\n")
      .filter((file) => file !== "");
    expect(files.length).toBeGreaterThanOrEqual(3);
    const checked: string[] = [];
    const offences: string[] = [];
    for (const file of files) {
      const result = findWorkflowCheckoutCredentialOffences(file, read(file));
      checked.push(...result.checked);
      offences.push(...result.offences);
    }
    // Named jobs, not a count: proves the parser reads each workflow without
    // breaking whenever a job is added or removed.
    expect(checked).toEqual(
      expect.arrayContaining([
        ".github/workflows/ci.yml: jobs.scope",
        ".github/workflows/ci.yml: jobs.deploy-app",
        ".github/workflows/ci.yml: jobs.release-cli",
        ".github/workflows/ci.yml: jobs.publish-npm",
        ".github/workflows/cli-install.yml: jobs.build",
        ".github/workflows/cli-install.yml: jobs.install",
        ".github/workflows/wordpress.yml: jobs.publish",
        ".github/workflows/jetbrains.yml: jobs.publish",
      ]),
    );
    expect(offences).toEqual([]);
  });

  it("checks persist-credentials on actions/checkout steps even when another key precedes uses", () => {
    const missing = findWorkflowCheckoutCredentialOffences(
      "test.yml",
      `
jobs:
  scope:
    runs-on: ubuntu-latest
    steps:
      - if: github.event_name == 'push'
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7
`,
    );
    expect(missing.checked).toEqual(["test.yml: jobs.scope"]);
    expect(missing.offences).toEqual(["test.yml: jobs.scope (persist-credentials: missing)"]);

    const configured = findWorkflowCheckoutCredentialOffences(
      "test.yml",
      `
jobs:
  scope:
    runs-on: ubuntu-latest
    steps:
      - if: github.event_name == 'push'
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7
        with:
          persist-credentials: false # keep token out of .git/config
`,
    );
    expect(configured.checked).toEqual(["test.yml: jobs.scope"]);
    expect(configured.offences).toEqual([]);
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
      { id: "step-only-timeout", hasRunsOn: true, timeoutMinutes: undefined, hasMatrix: false, failFast: undefined },
      { id: "reusable-caller", hasRunsOn: false, timeoutMinutes: undefined, hasMatrix: false, failFast: undefined },
      { id: "valid-job", hasRunsOn: true, timeoutMinutes: "5", hasMatrix: false, failFast: undefined },
    ]);
  });

  it("reads strategy matrix and fail-fast settings while ignoring step-level keys", () => {
    const jobs = parseWorkflowJobs(`
jobs:
  matrix-missing-fail-fast:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        php: ["7.4", "8.4"]
    steps:
      - run: |
          fail-fast: false
  matrix-valid:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        os: [ubuntu-latest]
      fail-fast: false # keep sibling legs running
`);
    expect(jobs).toEqual([
      {
        id: "matrix-missing-fail-fast",
        hasRunsOn: true,
        timeoutMinutes: undefined,
        hasMatrix: true,
        failFast: undefined,
      },
      {
        id: "matrix-valid",
        hasRunsOn: true,
        timeoutMinutes: undefined,
        hasMatrix: true,
        failFast: "false",
      },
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
      { id: "a", hasRunsOn: true, timeoutMinutes: undefined, hasMatrix: false, failFast: undefined },
      { id: "b", hasRunsOn: true, timeoutMinutes: "5", hasMatrix: false, failFast: undefined },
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

  it("signs, verifies and attests the JetBrains plugin before publishing it", () => {
    const jobs = parseWorkflowWiring(read(".github/workflows/jetbrains.yml"));
    const { steps = [], text = "" } = jobs.find((job) => job.id === "publish") ?? {};
    const order = [
      "signPlugin verifyPluginSignature",
      "sha256sum",
      "actions/attest-build-provenance@",
      "publishPlugin",
    ];
    const at = order.map((part) => steps.findIndex((step) => `${step.uses ?? ""} ${step.run ?? ""}`.includes(part)));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    // Only the step that publishes can.
    expect(steps.flatMap((step, i) => (step.env.has("PUBLISH_TOKEN") ? [i] : []))).toEqual([at[3]]);
    // And only this job can attest.
    expect(text).toContain("attestations: write");
    expect(jobs.filter((job) => job.text.includes(": write")).map((job) => job.id)).toEqual(["publish"]);
  });

  it("hashes and attests staged WordPress plugin files before committing to SVN", () => {
    const jobs = parseWorkflowWiring(read(".github/workflows/wordpress.yml"));
    const { steps = [], text = "" } = jobs.find((job) => job.id === "publish") ?? {};
    const order = ["rsync", "sha256sum", "actions/attest-build-provenance@", "svn commit"];
    const at = order.map((part) => steps.findIndex((step) => `${step.uses ?? ""} ${step.run ?? ""}`.includes(part)));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    const readyAt = steps.findIndex((step) => step.id === "ready");
    expect(readyAt).toBeGreaterThanOrEqual(0);
    // Only the credential check and commit step can read SVN_PASSWORD.
    expect(steps.flatMap((step, i) => (step.env.has("SVN_PASSWORD") ? [i] : []))).toEqual([readyAt, at[3]]);
    // Only publish gets write permissions, for provenance attestation.
    expect(text).toContain("id-token: write");
    expect(text).toContain("attestations: write");
    expect(jobs.filter((job) => job.text.includes(": write")).map((job) => job.id)).toEqual(["publish"]);
  });

  it("caches pinned Bun archives before building standalone CLI binaries", () => {
    const targets = [
      { file: ".github/workflows/cli-install.yml", job: "build", buildRun: "build:binaries" },
      { file: ".github/workflows/ci.yml", job: "release-cli", buildRun: "release:binaries --build" },
    ];
    for (const { file, job: jobId, buildRun } of targets) {
      const job = parseWorkflowWiring(read(file)).find((j) => j.id === jobId);
      expect(job, `${file}: jobs.${jobId}`).toBeDefined();
      const steps = job?.steps ?? [];
      const cacheIndex = steps.findIndex(
        (step) => step.uses?.startsWith("actions/cache@") === true && step.with.get("path") === "~/.cache/tellfix-bun",
      );
      const buildIndex = steps.findIndex((step) => step.run?.includes(buildRun) === true);
      expect(cacheIndex, `${file}: jobs.${jobId} cache step`).toBeGreaterThanOrEqual(0);
      expect(buildIndex, `${file}: jobs.${jobId} build step`).toBeGreaterThan(cacheIndex);
      const cacheStep = steps[cacheIndex];
      expect(cacheStep?.with.get("key")).toBe(
        "tellfix-bun-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('packages/cli/scripts/binaries.ts') }}",
      );
      expect(cacheStep?.with.has("restore-keys")).toBe(false);
    }
  });

  it("wires budget-aware main-only caches and Linux-only Dart checks across mobile workflows", () => {
    // By name, not commit: Dependabot moves the pins, and another test checks them.
    const uses = (step: WorkflowStep, action: string) => step.uses?.startsWith(`${action}@`) === true;
    const isGradleSetup = (step: WorkflowStep) => uses(step, "gradle/actions/setup-gradle");

    const expectMainOnlyCache = (
      steps: WorkflowStep[],
      opts: {
        id: string;
        path: string;
        key: string;
        osCondition?: string;
        beforeRun: string;
        saveAfterRun?: string;
      },
    ) => {
      const restoreIndex = steps.findIndex(
        (step) => step.id === opts.id && uses(step, "actions/cache/restore") && step.with.get("path") === opts.path,
      );
      expect(restoreIndex, `restore step ${opts.id}`).toBeGreaterThanOrEqual(0);
      const restoreStep = steps[restoreIndex];
      expect(restoreStep?.with.get("key")).toBe(opts.key);
      expect(restoreStep?.with.has("restore-keys")).toBe(false);
      expect(restoreStep?.if).toBe(opts.osCondition);

      const useIndex = steps.findIndex((step) => step.run?.includes(opts.beforeRun) === true);
      expect(useIndex, `step using ${opts.id}`).toBeGreaterThan(restoreIndex);

      const saveIndex = steps.findIndex(
        (step) => uses(step, "actions/cache/save") && step.with.get("path") === opts.path,
      );
      expect(saveIndex, `save step ${opts.id}`).toBeGreaterThan(restoreIndex);
      if (opts.saveAfterRun !== undefined) {
        const afterIndex = steps.findIndex((step) => step.run?.includes(opts.saveAfterRun ?? "") === true);
        expect(saveIndex, `save step ${opts.id} after ${opts.saveAfterRun}`).toBeGreaterThan(afterIndex);
      }
      const saveStep = steps[saveIndex];
      expect(saveStep?.with.get("key")).toBe(`\${{ steps.${opts.id}.outputs.cache-primary-key }}`);
      const expectedIf = [
        ...(opts.osCondition ? [opts.osCondition] : []),
        "github.ref == 'refs/heads/main'",
        `steps.${opts.id}.outputs.cache-hit != 'true'`,
      ].join(" && ");
      expect(saveStep?.if).toBe(expectedIf);
    };

    const expectNoUnguardedCacheSaves = (file: string, steps: WorkflowStep[]) => {
      const unguarded = steps.filter((step) => uses(step, "actions/cache"));
      expect(unguarded, `${file} should use restore + main-only save`).toEqual([]);
    };

    // Android workflow
    const androidJob = parseWorkflowWiring(read(".github/workflows/android.yml")).find((j) => j.id === "android");
    expect(androidJob).toBeDefined();
    const androidSteps = androidJob?.steps ?? [];
    expectNoUnguardedCacheSaves(".github/workflows/android.yml", androidSteps);
    const androidGradleIndex = androidSteps.findIndex(isGradleSetup);
    const androidBuildIndex = androidSteps.findIndex((step) => step.run?.includes("./gradlew") === true);
    expect(androidGradleIndex).toBeGreaterThanOrEqual(0);
    expect(androidBuildIndex).toBeGreaterThan(androidGradleIndex);
    expect(androidSteps[androidGradleIndex]?.with.get("cache-read-only")).toBe(
      "${{ github.ref != 'refs/heads/main' }}",
    );
    expectMainOnlyCache(androidSteps, {
      id: "robolectric-cache",
      path: "~/.gradle/robolectric",
      key: "robolectric-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('mobile/android/tellfix-android/build.gradle.kts') }}",
      beforeRun: ":tellfix-android:testDebugUnitTest",
      saveAfterRun: ":tellfix-android:testDebugUnitTest",
    });

    // Flutter workflow
    const flutterJob = parseWorkflowWiring(read(".github/workflows/flutter.yml")).find((j) => j.id === "example");
    expect(flutterJob).toBeDefined();
    const flutterSteps = flutterJob?.steps ?? [];
    expectNoUnguardedCacheSaves(".github/workflows/flutter.yml", flutterSteps);
    // The SDK is too big to cache, and the plugin's only pod is the local Flutter one
    expect(
      flutterSteps.filter((step) => uses(step, "actions/cache/save")).map((step) => step.with.get("path")),
    ).toEqual(["~/.pub-cache"]);
    expectMainOnlyCache(flutterSteps, {
      id: "pub-cache",
      path: "~/.pub-cache",
      key: "flutter-pub-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('mobile/flutter/pubspec.yaml', 'mobile/flutter/example/pubspec.yaml') }}",
      beforeRun: "flutter pub get",
      saveAfterRun: "flutter pub add tellfix",
    });
    const flutterGradleIndex = flutterSteps.findIndex(isGradleSetup);
    const flutterAndroidBuildIndex = flutterSteps.findIndex((step) => step.run?.includes("flutter build apk") === true);
    expect(flutterGradleIndex).toBeGreaterThanOrEqual(0);
    expect(flutterAndroidBuildIndex).toBeGreaterThan(flutterGradleIndex);
    expect(flutterSteps[flutterGradleIndex]?.if).toBe("runner.os == 'Linux'");
    expect(flutterSteps[flutterGradleIndex]?.with.get("cache-read-only")).toBe(
      "${{ github.ref != 'refs/heads/main' }}",
    );
    const prepareStep = flutterSteps.find(
      (step) => step.run?.includes("sh tool/prepare.sh") && step.run?.includes("flutter pub get"),
    );
    expect(prepareStep).toBeDefined();
    expect(prepareStep?.if).toBeUndefined();

    const dartCheckStep = flutterSteps.find((step) => step.run?.includes("sh tool/generate.sh"));
    expect(dartCheckStep).toBeDefined();
    expect(dartCheckStep?.if).toBe("runner.os == 'Linux'");
    for (const cmd of [
      "git diff --exit-code",
      "dart format",
      "flutter analyze",
      "flutter test",
      "flutter pub publish --dry-run",
    ]) {
      expect(dartCheckStep?.run).toContain(cmd);
    }

    // React Native workflow
    const rnJob = parseWorkflowWiring(read(".github/workflows/react-native.yml")).find((j) => j.id === "example");
    expect(rnJob).toBeDefined();
    const rnSteps = rnJob?.steps ?? [];
    expectNoUnguardedCacheSaves(".github/workflows/react-native.yml", rnSteps);
    expectMainOnlyCache(rnSteps, {
      id: "npm-cache",
      path: "~/.npm",
      key: "react-native-npm-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('mobile/react-native/example/package.json') }}",
      beforeRun: "npm install --no-audit --no-fund",
      saveAfterRun: "npm install --no-audit --no-fund",
    });
    const rnGradleIndex = rnSteps.findIndex(isGradleSetup);
    const rnAndroidBuildIndex = rnSteps.findIndex((step) => step.run?.includes("./gradlew") === true);
    expect(rnGradleIndex).toBeGreaterThanOrEqual(0);
    expect(rnAndroidBuildIndex).toBeGreaterThan(rnGradleIndex);
    expect(rnSteps[rnGradleIndex]?.if).toBe("runner.os == 'Linux'");
    expect(rnSteps[rnGradleIndex]?.with.get("cache-read-only")).toBe("${{ github.ref != 'refs/heads/main' }}");
    expectMainOnlyCache(rnSteps, {
      id: "cocoapods-cache",
      path: "~/Library/Caches/CocoaPods",
      key: "react-native-cocoapods-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('mobile/react-native/example/package.json', 'mobile/react-native/package.json', 'mobile/react-native/ios/TellfixExpo.podspec') }}",
      osCondition: "runner.os == 'macOS'",
      beforeRun: "pod install",
      saveAfterRun: "pod install",
    });

    // JetBrains stays uncached to avoid multi-GB IDE verifier downloads in Actions cache
    const jetbrainsJobs = parseWorkflowWiring(read(".github/workflows/jetbrains.yml"));
    for (const job of jetbrainsJobs) {
      const setupGradle = job.steps.find(isGradleSetup);
      expect(setupGradle?.with.get("cache-disabled"), `jetbrains.yml: jobs.${job.id}`).toBe("true");
    }
  });

  it("checks pnpm-lock.yaml on every CI setup run, even when node_modules comes from cache", () => {
    const steps = read(".github/actions/setup/action.yml")
      .split(/^ {4}- /m)
      .slice(1);
    const installs = steps.filter((step) => /\brun:.*\bpnpm install\b/.test(step));
    expect(installs).toHaveLength(1);
    expect(installs[0]).toMatch(/^\s*run: pnpm install --frozen-lockfile$/m);
    expect(installs[0]).not.toMatch(/^\s*if:/m);

    // After a node_modules hit the store is empty, and setup-node would save it that way.
    const setupNode = steps.find((step) => step.includes("actions/setup-node@"));
    expect(setupNode).toBeDefined();
    expect(setupNode).not.toMatch(/^\s*cache:/m);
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

describe("Self-hosted support links", () => {
  it("hides hosted support by default and accepts a Compose override before the dashboard build", () => {
    const build = read("Dockerfile").split('RUN pnpm --filter "@tellfix/backend..."')[0];
    expect(build).toMatch(/^ARG VITE_SUPPORT_URL=$/m);
    const args = read("compose.yaml").split("x-build: &build")[1]?.split("\n\n")[0];
    expect(args).toContain("    - VITE_SUPPORT_URL");
  });
});

describe("Docker build caching", () => {
  it("copies workspace package.json manifests and runs pnpm install before copying full source", () => {
    const dockerfile = read("Dockerfile");
    const buildStage = dockerfile.split(/^FROM base AS build$/m)[1]?.split(/^FROM /m)[0] ?? "";
    expect(buildStage).not.toBe("");

    const installAt = buildStage.search(/^\s*pnpm install --frozen-lockfile --offline\b/m);
    const copyAllAt = buildStage.search(/^COPY \. \.$/m);
    const buildAt = buildStage.indexOf('RUN pnpm --filter "@tellfix/backend..."');

    expect(installAt).toBeGreaterThan(0);
    expect(copyAllAt).toBeGreaterThan(installAt);
    expect(buildAt).toBeGreaterThan(copyAllAt);

    // Every Docker-relevant workspace manifest must be copied before pnpm install.
    const beforeInstall = buildStage.slice(0, installAt);
    const dockerWorkspaceDirs = [
      "backend",
      "dashboard",
      "widget",
      ...readdirSync(new URL("packages/", ROOT), { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => `packages/${d.name}`)
        .toSorted(),
    ];
    for (const dir of dockerWorkspaceDirs) {
      expect(beforeInstall, `${dir}/package.json`).toContain(`COPY ${dir}/package.json ./${dir}/package.json`);
    }
  });

  it("excludes non-Docker directories from .dockerignore", () => {
    const lines = new Set(
      read(".dockerignore")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== "" && !line.startsWith("#")),
    );
    for (const dir of [".github", "docs", "e2e", "extension", "integrations", "mobile", "scripts"]) {
      expect(lines.has(dir), `.dockerignore should exclude ${dir}`).toBe(true);
    }
  });

  it("path-filters docker on main, bounds BuildKit GHA cache exports, and scopes actions: write to main pruning", () => {
    const ci = read(".github/workflows/ci.yml");
    const jobs = parseWorkflowWiring(ci);

    // Workflow-level permissions stay read-only.
    expect(ci).toMatch(/^permissions:\n {2}contents: read\n\njobs:/m);

    // scope: docker filter includes ci.yml and pick follows the path-filtered pattern on main.
    const scope = jobs.find((j) => j.id === "scope");
    const dockerFilter = scope?.steps.find((s) => s.filters !== undefined)?.filters?.get("docker") ?? [];
    expect(dockerFilter).toContain(".github/workflows/ci.yml");

    const pick = scope?.steps.find((s) => s.id === "pick");
    expect(pick?.env.get("DOCKER")).toBe(
      "${{ github.event_name == 'workflow_dispatch' || steps.filter.outputs.everything == 'true' || steps.filter.outputs.docker == 'true' }}",
    );
    expect(pick?.run).not.toContain('echo "docker=true"');
    expect(pick?.run?.match(/echo "docker=\$DOCKER"/g)).toHaveLength(2);

    // docker job: mode=max on migrate only, mode=min on api and web, read-only on PRs, no write permissions.
    const docker = jobs.find((j) => j.id === "docker");
    expect(docker?.text).not.toContain("actions: write");
    expect(docker?.text).toContain(
      "github.event_name != 'pull_request' && 'migrate.cache-to=type=gha,mode=max,scope=docker-migrate'",
    );
    expect(docker?.text).toContain(
      "github.event_name != 'pull_request' && 'api.cache-to=type=gha,mode=min,scope=docker-api'",
    );
    expect(docker?.text).toContain(
      "github.event_name != 'pull_request' && 'web.cache-to=type=gha,mode=min,scope=docker-web'",
    );

    // prune-docker-cache: main-only, needs docker, only job with actions: write.
    const prune = jobs.find((j) => j.id === "prune-docker-cache");
    expect(prune?.needs).toEqual(["docker"]);
    expect(prune?.if).toBe("github.event_name != 'pull_request' && github.ref == 'refs/heads/main'");
    expect(prune?.text).toContain("actions: write");
    expect(jobs.filter((j) => j.text.includes("actions: write")).map((j) => j.id)).toEqual(["prune-docker-cache"]);

    // deploy-gate remains independent of docker and prune-docker-cache.
    const deployGate = jobs.find((j) => j.id === "deploy-gate");
    expect(deployGate?.needs).toEqual(["checks", "test", "build", "e2e", "frameworks"]);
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
    expect(read(".githooks/pre-commit")).toMatch(/\npnpm format:check\npnpm lint\npnpm test:repo\n$/);
    expect(read(".githooks/pre-push")).toMatch(/\npnpm typecheck\n$/);
    const scope = parseWorkflowWiring(read(".github/workflows/ci.yml")).find((job) => job.id === "scope");
    const everything = scope?.steps.find((s) => s.filters !== undefined)?.filters?.get("everything");
    expect(everything).toContain(".githooks/**");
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
    const hooksPath = () =>
      spawnSync("git", ["config", "--get", "core.hooksPath"], {
        cwd: repo,
        env: env(),
        encoding: "utf8",
      }).stdout.trim();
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
      git(
        join(dir, "main"),
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "init",
      );
      git(join(dir, "main"), "worktree", "add", "-q", join(dir, "wt"));
      expect(spawnSync("/bin/sh", [script], { cwd: join(dir, "wt"), env }).status).toBe(0);
      expect(git(join(dir, "main"), "config", "--get", "core.hooksPath").trim()).toBe(".githooks");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// What CI runs for a pull request's files. `scope` turns paths filters into
// outputs, each job runs on one of them, and pnpm adds the changed packages'
// dependents. A file a package reads without depending on the package that
// holds it reaches that package's tests only through a filter, so the tests
// below read ci.yml the way GitHub runs it and check both ends: every filter
// and output leads to a job, and every read across packages is covered.

type WorkflowStep = {
  id: string | undefined;
  if: string | undefined;
  uses: string | undefined;
  run: string | undefined;
  env: Map<string, string>;
  with: Map<string, string>;
  /** a dorny/paths-filter step's filters: name to patterns */
  filters: Map<string, string[]> | undefined;
};

type WorkflowJobWiring = {
  id: string;
  /** the job's lines, without comment lines */
  text: string;
  needs: string[];
  if: string | undefined;
  outputs: Map<string, string>;
  steps: WorkflowStep[];
};

const indentOf = (line: string) => line.length - line.trimStart().length;

/** The lines under the first one `key` matches, up to the next at its indent or less. */
function linesUnder(lines: string[], key: RegExp): string[] | undefined {
  const at = lines.findIndex((line) => key.test(line));
  if (at < 0) return undefined;
  const indent = indentOf(lines[at] ?? "");
  const end = lines.findIndex((line, i) => i > at && line.trim() !== "" && indentOf(line) <= indent);
  return lines.slice(at + 1, end < 0 ? undefined : end);
}

/** A key's value: the rest of its line and any block (`|`, `>-`) under it. */
function valueOf(lines: string[], key: RegExp): string | undefined {
  const at = lines.findIndex((line) => key.test(line));
  if (at < 0) return undefined;
  const rest = (lines[at] ?? "").replace(key, "").trim();
  return [rest, ...(linesUnder(lines, key) ?? [])].join("\n");
}

/** One level of `key: value` pairs. */
function mappingOf(lines: string[] | undefined): Map<string, string> {
  const items = (lines ?? []).filter((line) => line.trim() !== "");
  const indent = Math.min(...items.map(indentOf));
  const pairs = new Map<string, string>();
  for (const line of items) {
    const pair = indentOf(line) === indent ? /^([\w-]+):\s*(.*)$/.exec(line.trim()) : null;
    if (pair) pairs.set(pair[1] ?? "", pair[2] ?? "");
  }
  return pairs;
}

/** dorny/paths-filter's `filters: |` block. The matcher below reads `*`, `**`
 *  and `?` only, so anything else in a pattern fails here instead of matching nothing. */
function parsePathsFilters(lines: string[]): Map<string, string[]> {
  const filters = new Map<string, string[]>();
  let current: string[] | undefined;
  for (const line of lines.map((l) => l.trim()).filter((l) => l !== "")) {
    const name = /^([\w-]+):$/.exec(line);
    if (name) {
      current = [];
      filters.set(name[1] ?? "", current);
      continue;
    }
    const item = /^-\s+(.+)$/.exec(line);
    if (!item || !current) throw new Error(`unreadable paths filter line: ${line}`);
    const pattern = (item[1] ?? "").replace(/\s+#.*$/, "").replace(/^(["'])(.*)\1$/, "$2");
    if (/[{}[\]!]/.test(pattern)) throw new Error(`paths filter pattern this test can't match: ${pattern}`);
    current.push(pattern);
  }
  return filters;
}

function parseWorkflowWiring(source: string): WorkflowJobWiring[] {
  const lines = source.split(/\r?\n/).filter((line) => !/^\s*#/.test(line));
  const body = linesUnder(lines, /^jobs:\s*$/) ?? [];
  const jobs: WorkflowJobWiring[] = [];
  for (const [at, line] of body.entries()) {
    const key = /^ {2}([\w-]+):\s*$/.exec(line);
    if (!key) continue;
    const end = body.findIndex((l, i) => i > at && /^ {2}\S/.test(l));
    const job = body.slice(at + 1, end < 0 ? undefined : end);
    const needs = (valueOf(job, /^ {4}needs:/) ?? "")
      .replace(/[[\]]/g, "")
      .split(",")
      .map((n) => n.trim())
      .filter((n) => n !== "");
    const stepLines = linesUnder(job, /^ {4}steps:\s*$/) ?? [];
    const starts = stepLines.flatMap((l, i) =>
      /^\s*- /.test(l) && indentOf(l) === indentOf(stepLines[0] ?? "") ? [i] : [],
    );
    const steps = starts.map((start, i) => {
      // `- uses: x` becomes `  uses: x`, so the step's keys share one indent
      const step = stepLines.slice(start, starts[i + 1]).map((l, j) => (j === 0 ? l.replace("- ", "  ") : l));
      const prop = (name: string) => new RegExp(`^ {${indentOf(step[0] ?? "")}}${name}:`);
      const uses = valueOf(step, prop("uses"))?.replace(/\s+#.*$/, "");
      const filters = uses?.startsWith("dorny/paths-filter@") ? linesUnder(step, /^\s*filters:\s*\|/) : undefined;
      return {
        id: valueOf(step, prop("id")),
        if: valueOf(step, prop("if")),
        uses,
        run: valueOf(step, prop("run")),
        env: mappingOf(linesUnder(step, new RegExp(`${prop("env").source}\\s*$`))),
        with: mappingOf(linesUnder(step, new RegExp(`${prop("with").source}\\s*$`))),
        filters: filters === undefined ? undefined : parsePathsFilters(filters),
      };
    });
    jobs.push({
      id: key[1] ?? "",
      text: job.join("\n"),
      needs,
      if: valueOf(job, /^ {4}if:/),
      outputs: mappingOf(linesUnder(job, /^ {4}outputs:\s*$/)),
      steps,
    });
  }
  return jobs;
}

function findWorkflowCheckoutCredentialOffences(
  file: string,
  source: string,
): { checked: string[]; offences: string[] } {
  const checked: string[] = [];
  const offences: string[] = [];
  for (const job of parseWorkflowWiring(source)) {
    for (const step of job.steps) {
      if (!step.uses?.startsWith("actions/checkout@")) continue;
      checked.push(`${file}: jobs.${job.id}`);
      const raw = step.with.get("persist-credentials");
      const value = raw?.replace(/\s+#.*$/, "").trim();
      if (value !== "false") {
        offences.push(`${file}: jobs.${job.id} (persist-credentials: ${value || "missing"})`);
      }
    }
  }
  return { checked, offences };
}

/** What a step writes to its outputs, when this can tell: a paths filter's
 *  filters, or a script's `echo "name=..." >> "$GITHUB_OUTPUT"` lines. */
function stepOutputNames(step: WorkflowStep): Set<string> | undefined {
  if (step.filters) return new Set(step.filters.keys());
  const names = [...(step.run ?? "").matchAll(/echo "([\w-]+)=[^"]*" >> "\$GITHUB_OUTPUT"/g)].map((m) => m[1] ?? "");
  return names.length > 0 ? new Set(names) : undefined;
}

/** A filter, an output or a job condition that leads nowhere, or reads something that isn't there. */
function workflowWiringOffences(file: string, source: string): string[] {
  const jobs = parseWorkflowWiring(source);
  const byId = new Map(jobs.map((job) => [job.id, job]));
  const offences: string[] = [];
  for (const job of jobs) {
    const where = `${file}: jobs.${job.id}`;
    for (const m of job.text.matchAll(/steps\.([\w-]+)\.outputs\.([\w-]+)/g)) {
      const step = job.steps.find((s) => s.id === m[1]);
      const written = step === undefined ? undefined : stepOutputNames(step);
      if (step === undefined) offences.push(`${where} reads steps.${m[1]}, a step it doesn't have`);
      else if (written !== undefined && !written.has(m[2] ?? ""))
        offences.push(`${where} reads steps.${m[1]}.outputs.${m[2]}, which that step never sets`);
    }
    for (const step of job.steps) {
      for (const name of step.run === undefined ? [] : (stepOutputNames(step) ?? [])) {
        if (!job.text.includes(`steps.${step.id}.outputs.${name}`))
          offences.push(`${where}: steps.${step.id ?? "?"} sets ${name}, which nothing reads`);
      }
      for (const name of step.filters?.keys() ?? []) {
        if (!job.text.includes(`steps.${step.id}.outputs.${name}`))
          offences.push(`${where}: paths filter ${name} feeds nothing`);
      }
      // a filter read into a script's env and then never used feeds nothing either
      for (const [name, value] of step.env) {
        if (step.run === undefined || !/steps\.[\w-]+\.outputs\./.test(value)) continue;
        if (!new RegExp(`\\$\\{?${name}\\b`).test(step.run))
          offences.push(`${where}: env ${name} is never used by its script`);
      }
    }
    for (const m of job.text.matchAll(/needs\.([\w-]+)\.outputs\.([\w-]+)/g)) {
      if (!job.needs.includes(m[1] ?? "")) offences.push(`${where} reads needs.${m[1]}, a job it doesn't need`);
      else if (!byId.get(m[1] ?? "")?.outputs.has(m[2] ?? ""))
        offences.push(`${where} reads needs.${m[1]}.outputs.${m[2]}, which that job doesn't have`);
    }
    for (const name of job.outputs.keys()) {
      if (!jobs.some((other) => other.text.includes(`needs.${job.id}.outputs.${name}`)))
        offences.push(`${where}: output ${name} is read by no job`);
    }
  }
  return offences;
}

/** Whether a repo-relative path matches a paths filter pattern (picomatch, as dorny/paths-filter uses). */
function matchesFilterPattern(filePath: string, pattern: string): boolean {
  const source = pattern.replace(/\*\*\/|\/\*\*$|\*\*|\*|\?|[.+^${}()|[\]\\]/g, (token) => {
    if (token === "**/") return "(?:.*/)?";
    if (token === "/**") return "(?:/.*)?";
    if (token === "**") return ".*";
    if (token === "*") return "[^/]*";
    if (token === "?") return "[^/]";
    return `\\${token}`;
  });
  return new RegExp(`^${source}$`).test(filePath);
}

const CODE_FILE = /\.[cm]?[jt]sx?$/;

/** Every path a file names outside its own folder: `../` paths (from the
 *  file, or for a cwd and a bare readFileSync from its package, the working
 *  directory its tests run in), the paths it joins onto `import.meta` folders,
 *  and `git` pathspecs. Repo-relative; may point outside the repository. */
function pathsNamedBy(file: string, pkgDir: string): string[] {
  const source = read(file)
    .split("\n")
    .filter((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line))
    .join("\n");
  const dir = posix.dirname(file);
  const named = new Set<string>();
  const literals = (text: string) =>
    [...text.matchAll(/"([^"\n]*)"|'([^'\n]*)'|`([^`$\n]*)`/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");

  // `../x` literals: imports, new URL, vi.mock; a server's cwd and a bare
  // readFileSync are from the working directory, the package's
  for (const m of source.matchAll(/["'`]((?:\.\.\/)+[^"'`$\n?#]*)/g)) named.add(posix.join(dir, m[1] ?? ""));
  const fromCwd =
    /(?:\bcwd:\s*|\b(?:readFileSync|readFile|existsSync|statSync|readdirSync|createReadStream)\(\s*)["'`]((?:\.\.\/)+[^"'`$\n?#]*)/g;
  for (const m of source.matchAll(fromCwd)) named.add(posix.join(pkgDir, m[1] ?? ""));

  // folders named after import.meta (`const ROOT = join(import.meta.dirname, "../..")`), and joins onto them
  const bases = new Map<string, string>();
  const joined = (name: string, args: string) => {
    const base = bases.get(name);
    return base === undefined ? undefined : posix.join(base, ...literals(args));
  };
  for (const m of source.matchAll(/\b(?:const|let)\s+(\w+)\s*=\s*([^;\n]+)/g)) {
    const [, name = "", value = ""] = m;
    const join = /^(?:join|resolve)\(\s*(\w+)\s*((?:,\s*["'`][^"'`$]*["'`]\s*)+)\)/.exec(value);
    const folder =
      /^(?:join|resolve|dirname|fileURLToPath|new URL)\(/.test(value) && /import\.meta\.(?:dirname|url)/.test(value);
    if (folder) bases.set(name, posix.join(dir, ...literals(value)));
    else if (join) {
      const path = joined(join[1] ?? "", join[2] ?? "");
      if (path !== undefined) bases.set(name, path);
    }
  }
  for (const m of source.matchAll(/\b(?:join|resolve)\(\s*(\w+)\s*((?:,\s*["'`][^"'`$]*["'`]\s*)+)[,)]/g)) {
    const path = joined(m[1] ?? "", m[2] ?? "");
    if (path !== undefined) named.add(path);
  }
  for (const m of source.matchAll(/new URL\(\s*["'`]([^"'`$]*)["'`]\s*,\s*(\w+)\s*\)/g)) {
    const base = bases.get(m[2] ?? "");
    if (base !== undefined) named.add(posix.join(base, m[1] ?? ""));
  }
  for (const m of source.matchAll(/\$\{(\w+)\}\/([^`$]*)/g)) {
    const base = bases.get(m[1] ?? "");
    if (base !== undefined) named.add(posix.join(base, m[2] ?? ""));
  }

  // git pathspecs: `"git", ["ls-files", "--", "a", ...PATHS], { cwd: ROOT }`
  const arrays = new Map(
    [...source.matchAll(/\b(?:const|let)\s+(\w+)\s*=\s*\[([^\]]*)\]/g)].map(
      (m) => [m[1] ?? "", literals(m[2] ?? "")] as const,
    ),
  );
  for (const m of source.matchAll(/["']git["']\s*,\s*\[((?:\s*(?:"[^"]*"|'[^']*'|\.\.\.\w+|\w+)\s*,?)*)\]([^)]*)/g)) {
    const args = [...(m[1] ?? "").matchAll(/"([^"]*)"|'([^']*)'|\.\.\.(\w+)/g)].flatMap((a) =>
      a[3] === undefined ? [a[1] ?? a[2] ?? ""] : (arrays.get(a[3]) ?? []),
    );
    const sub = args.find((a) => !a.startsWith("-"));
    if (sub !== "grep" && sub !== "ls-files") continue;
    const dash = args.indexOf("--");
    const specs =
      dash >= 0
        ? args.slice(dash + 1)
        : sub === "ls-files"
          ? args.slice(args.indexOf(sub) + 1).filter((a) => !a.startsWith("-"))
          : [];
    const cwd = /\bcwd:\s*(?:fileURLToPath\()?(\w+)/.exec(m[2] ?? "")?.[1];
    const from = (cwd === undefined ? undefined : bases.get(cwd)) ?? pkgDir;
    for (const spec of specs) {
      if (spec.startsWith(":")) continue;
      // a glob names the folder it starts in
      const fixed = spec.split(/[*?[]/)[0] ?? "";
      named.add(posix.join(from, fixed === spec ? spec : posix.dirname(`${fixed}x`)));
    }
  }
  return [...named].map((path) => posix.normalize(path).replace(/\/+$/, ""));
}

/** The paths a file reads outside its package, each with the tracked files
 *  it stands for (a folder's files, or the one file). */
function crossPackageReads(
  file: string,
  pkgDir: string,
  trackedFiles: string[],
  topDirs: Set<string>,
): Map<string, string[]> {
  const reads = new Map<string, string[]>();
  const exists = (path: string) => existsSync(new URL(path, ROOT));
  const outside = (path: string) => path !== pkgDir && !path.startsWith(`${pkgDir}/`);
  for (const named of pathsNamedBy(file, pkgDir)) {
    if (named === "" || named === "." || named === ".." || named.startsWith("../") || !outside(named)) continue;
    // an import without its extension, or .js for .ts
    const path = [
      named,
      `${named}.ts`,
      `${named}.tsx`,
      `${named}/index.ts`,
      named.replace(/\.js$/, ".ts"),
      named.replace(/\.jsx?$/, ".tsx"),
    ].find(exists);
    if (path === undefined) {
      // not there: a build's output (widget/dist/widget.js) counts when its top folder does; other strings don't
      if (topDirs.has(named.split("/")[0] ?? "")) reads.set(named, [named]);
    } else if (!statSync(new URL(path, ROOT)).isDirectory()) {
      reads.set(path, [path]);
    } else {
      const inside = trackedFiles.filter(
        (f) => f.startsWith(`${path}/`) && !f.includes("/node_modules/") && outside(f),
      );
      reads.set(path, inside.length > 0 ? inside : [`${path}/x`]);
    }
  }
  return reads;
}

/** Files a package's tests read that a change to wouldn't run them, and filter patterns no test reads. */
function scopeOffences(ci: string): { offences: string[]; reads: string[]; jobs: string[] } {
  const trackedFiles = execFileSync("git", ["ls-files"], { cwd: fileURLToPath(ROOT), encoding: "utf8" })
    .split("\n")
    .filter((f) => f !== "");
  const topDirs = new Set(trackedFiles.filter((f) => f.includes("/")).map((f) => f.split("/")[0] ?? ""));
  const jobs = parseWorkflowWiring(ci);
  const job = (id: string) => {
    const found = jobs.find((j) => j.id === id);
    if (!found) throw new Error(`ci.yml has no ${id} job`);
    return found;
  };

  // scope: paths filters, read into the pick step's env, written to outputs
  const scope = job("scope");
  const filterStep = scope.steps.find((s) => s.filters !== undefined);
  const pick = scope.steps.find((s) => s.id === "pick");
  if (!filterStep?.filters || !pick?.run) throw new Error("scope has no paths filter step and pick step");
  const filters = filterStep.filters;
  const filtersOf = (name: string) => {
    const value = pick.env.get(name);
    if (value === undefined) throw new Error(`pick has no env ${name}`);
    return [...value.matchAll(new RegExp(`steps\\.${filterStep.id}\\.outputs\\.([\\w-]+)`, "g"))].map(
      (m) => m[1] ?? "",
    );
  };
  const matches = (name: string) => (file: string) =>
    filtersOf(name).some((filter) =>
      (filters.get(filter) ?? []).some((pattern) => matchesFilterPattern(file, pattern)),
    );

  // `if [ "$ALL" = true ]; then <everything> else <a pull request's files> fi`
  const run = pick.run.split("\n");
  const ifAt = run.findIndex((l) => /^\s*if \[ "\$\w+" = true \]; then$/.test(l));
  const allVar = /"\$(\w+)"/.exec(run[ifAt] ?? "")?.[1] ?? "";
  const at = (word: string, after: number) =>
    run.findIndex((l, i) => i > after && l.trim() === word && indentOf(l) === indentOf(run[ifAt] ?? ""));
  const elseAt = at("else", ifAt);
  const fiAt = at("fi", elseAt);
  if (ifAt < 0 || elseAt < 0 || fiAt < 0) throw new Error("can't read scope's pick step");
  const allBranch = run.slice(ifAt + 1, elseAt).join("\n");
  const prBranch = run.slice(elseAt + 1, fiAt).join("\n");
  const everything = matches(allVar);

  /** When a branch of pick sets `output` true for a changed file. */
  const sets = (branch: string, output: string): ((file: string) => boolean) => {
    const values = [...branch.matchAll(new RegExp(`echo "${output}=([^"]*)"`, "g"))].map((m) => m[1] ?? "");
    const fromVar = values.length === 1 ? /^\$(\w+)$/.exec(values[0] ?? "") : null;
    if (values.length === 1 && values[0] === "true") return () => true;
    if (fromVar) return matches(fromVar[1] ?? "");
    // `if [ "$A$B" = falsefalse ]; then echo "o=false"; else echo "o=true"; fi`
    const none = new RegExp(`if \\[ "((?:\\$\\w+)+)" = (?:false)+ \\]; then\\s*echo "${output}=false"`).exec(branch);
    if (none && values.toSorted().join(",") === "false,true") {
      const vars = (none[1] ?? "").split("$").filter((v) => v !== "");
      return (file) => vars.some((v) => matches(v)(file));
    }
    throw new Error(`can't read how scope's pick step sets ${output}`);
  };
  const runsOn = (output: string) => (file: string) =>
    everything(file) ? sets(allBranch, output)(file) : sets(prBranch, output)(file);
  const gate = (j: WorkflowJobWiring) => {
    const output = /^needs\.scope\.outputs\.([\w-]+) == 'true'$/.exec(j.if ?? "")?.[1];
    if (output === undefined) throw new Error(`jobs.${j.id} doesn't run on one of scope's outputs`);
    return output;
  };

  // pnpm's packages: all of them on `-r`, else the changed ones and their
  // dependents (...[HEAD^1]) and the ones a filter adds
  if (!allBranch.includes(`echo "packages=-r"`) || !prBranch.includes(`packages="--filter=...[HEAD^1]"`)) {
    throw new Error("can't read how scope's pick step picks packages");
  }
  const addedBy = new Map<string, string[]>();
  for (const m of prBranch.matchAll(/\[ "\$(\w+)" = true \] && packages="\$packages --filter=([^"\s]+)"/g)) {
    addedBy.set(m[2] ?? "", [...(addedBy.get(m[2] ?? "") ?? []), m[1] ?? ""]);
  }
  const test = job("test");
  if (
    !test.steps.some(
      (s) =>
        s.env.get("PACKAGES") === "${{ needs.scope.outputs.packages }}" &&
        /pnpm \$PACKAGES .*\btest\b/.test(s.run ?? ""),
    )
  ) {
    throw new Error("jobs.test doesn't run pnpm $PACKAGES test");
  }
  const testGate = runsOn(gate(test));

  const allPackages = [...PUBLISHED, ...PRIVATE];
  const dirOf = new Map(allPackages.map((dir) => [manifest(dir).name, dir]));
  const nameOf = (dir: string) => manifest(dir).name;
  const depsOf = (start: string) => {
    const seen = new Set([start]);
    for (const dir of seen) {
      const m = manifest(dir);
      for (const name of Object.keys({ ...m.dependencies, ...m.devDependencies, ...m.peerDependencies })) {
        const dep = dirOf.get(name);
        if (dep !== undefined) seen.add(dep);
      }
    }
    return seen;
  };
  const tracked = new Set(trackedFiles);
  const ownFile = (dir: string, f: string) =>
    f.startsWith(`${dir}/`) &&
    CODE_FILE.test(f) &&
    !f.startsWith(FRAMEWORK_APPS) &&
    !allPackages.some((other) => other !== dir && other.startsWith(`${dir}/`) && f.startsWith(`${other}/`));
  /** Test files and the package's own files they import, transitively: the helpers, and the code under test. */
  const withImports = (dir: string, roots: string[]) => {
    const files = new Set(roots);
    for (const file of files) {
      for (const m of read(file).matchAll(/["'`]((?:\.\.?\/)+[^"'`$\n?#]*)["'`]/g)) {
        const path = posix.join(posix.dirname(file), m[1] ?? "");
        const found = [path, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`, path.replace(/\.js$/, ".ts")].find((p) =>
          tracked.has(p),
        );
        if (found !== undefined && ownFile(dir, found)) files.add(found);
      }
    }
    return files;
  };

  const offences: string[] = [];
  const reads: string[] = [];
  const check = (file: string, pkgDir: string, covered: (read: string) => boolean, how: string, seen?: string[]) => {
    for (const [path, files] of crossPackageReads(file, pkgDir, trackedFiles, topDirs)) {
      reads.push(`${file} -> ${path}`);
      seen?.push(...files);
      const missed = files.filter((f) => !covered(f));
      const more = missed.length > 1 ? ` (and ${missed.length - 1} more in ${path})` : "";
      if (missed.length > 0) offences.push(`${file} reads ${missed[0]}${more}, and a change to it doesn't run ${how}`);
    }
  };

  // every package but the browser tests runs in jobs.test
  for (const dir of allPackages.filter((d) => d !== "e2e")) {
    const name = nameOf(dir);
    const deps = depsOf(dir);
    const adders = addedBy.get(name) ?? [];
    const selected = (file: string) =>
      everything(file) || [...deps].some((d) => file.startsWith(`${d}/`)) || adders.some((v) => matches(v)(file));
    const seen: string[] = [];
    const tests = trackedFiles.filter((f) => ownFile(dir, f) && /\.(?:test|spec)\.tsx?$/.test(f));
    for (const file of withImports(dir, tests)) {
      check(file, dir, (read) => testGate(read) && selected(read), `${name}'s tests (jobs.test)`, seen);
    }
    // and a filter that adds a package lists only what it reads
    const listed = adders.flatMap((v) =>
      filtersOf(v).flatMap((filter) => (filters.get(filter) ?? []).map((pattern) => [filter, pattern] as const)),
    );
    for (const [filter, pattern] of listed) {
      if (!seen.some((read) => matchesFilterPattern(read, pattern)))
        offences.push(`scope's ${filter} filter lists ${pattern}, which nothing in ${dir} reads`);
    }
  }

  // the browser tests: each job running a Playwright config, on its own output (no pnpm graph)
  const e2eScripts = manifest("e2e").scripts ?? {};
  const browserJobs: string[] = [];
  for (const j of jobs) {
    const script = j.steps
      .map((s) => /^pnpm -F @tellfix\/e2e ([\w:-]+)$/.exec(s.run ?? "")?.[1])
      .find((s) => s !== undefined);
    const command = script === undefined ? undefined : e2eScripts[script];
    if (command === undefined || !command.startsWith("playwright test")) continue;
    browserJobs.push(j.id);
    const config = `e2e/${/ -c (\S+)/.exec(command)?.[1] ?? "playwright.config.ts"}`;
    const text = read(config);
    const testDir = posix.join("e2e", /testDir:\s*"([^"]+)"/.exec(text)?.[1] ?? ".");
    const testMatch = /testMatch:\s*"([^"]+)"/.exec(text)?.[1];
    // the config (its global setup and servers too) and its tests
    const files = withImports("e2e", [
      config,
      ...trackedFiles.filter(
        (f) =>
          ownFile("e2e", f) &&
          f.startsWith(`${testDir}/`) &&
          (testMatch === undefined ? f.endsWith(".spec.ts") : posix.basename(f) === testMatch),
      ),
    ]);
    const on = runsOn(gate(j));
    const known = KNOWN_SCOPE_GAPS[j.id] ?? [];
    for (const file of files)
      check(file, "e2e", (r) => on(r) || known.some((p) => matchesFilterPattern(r, p)), `jobs.${j.id}`);
  }

  return { offences: [...new Set(offences)], reads, jobs: browserJobs };
}

/** Reads a job doesn't rerun on, on purpose. The frameworks test installs
 *  eleven apps from npm, so it reruns only when what it installs changes; it
 *  starts the backend and the dashboard too, which the e2e job covers. */
const KNOWN_SCOPE_GAPS: Record<string, string[]> = {
  frameworks: ["backend/**", "dashboard/**"],
};

describe("the browser tests' shards", () => {
  // Every file Playwright would take for a test by default, in folders too:
  // one that e2e/shards.ts doesn't list would never run.
  const specs = readdirSync(new URL("e2e/tests/", ROOT), { recursive: true, encoding: "utf8" }).filter((file) =>
    /\.(spec|test)\.[cm]?[jt]sx?$/.test(file),
  );

  it("run every spec file once between them, on the machines ci.yml starts", async () => {
    const { shardFiles } = await import("../e2e/shards.ts");
    const e2e =
      read(".github/workflows/ci.yml")
        .split("\n  e2e:\n")[1]
        ?.split(/\n {2}\S/)[0] ?? "";
    const shards = JSON.parse(/^ {8}shard: (\[.+\])$/m.exec(e2e)?.[1] ?? "[]") as string[];
    expect(shards.length).toBeGreaterThan(1);
    expect(shards).toEqual(shards.map((_, i) => `${i + 1}/${shards.length}`));
    expect(e2e).toContain("E2E_SHARD: ${{ matrix.shard }}");
    expect(shards.flatMap((shard) => shardFiles(shard)).toSorted()).toEqual(specs.toSorted());
    // without a shard, as on a person's machine, they all run
    expect(shardFiles(undefined)).toEqual(specs.toSorted());
  });

  it("keep a file nobody has timed, and refuse a shard that isn't there", async () => {
    const { shardFiles, splitFiles } = await import("../e2e/shards.ts");
    expect(splitFiles(["new.spec.ts", "slow.spec.ts", "a.spec.ts"], 2, { "slow.spec.ts": 40, "a.spec.ts": 2 })).toEqual(
      [["slow.spec.ts"], ["a.spec.ts", "new.spec.ts"]],
    );
    for (const shard of ["0/4", "5/4", "4", "a/b", "1/4 "]) expect(() => shardFiles(shard), shard).toThrow("E2E_SHARD");
    // more shards than files: an empty one would pass having run nothing
    expect(() => shardFiles("3/3", ["a.spec.ts", "b.spec.ts"])).toThrow("names no spec files");
  });

  it("fail when a file they were given ran no test", async () => {
    const { filesNotRun } = await import("../e2e/shards.ts");
    expect(filesNotRun(["a.spec.ts", "b.spec.ts"], ["/r/e2e/tests/a.spec.ts"])).toEqual(["b.spec.ts"]);
    expect(filesNotRun(["a.spec.ts"], ["/r/e2e/tests/a.spec.ts"])).toEqual([]);
  });
});

describe("CI scope", () => {
  it("wires every paths filter to a job, and every job's condition to an output that exists", () => {
    const files = execFileSync("git", ["ls-files", ".github/workflows/*.yml"], {
      cwd: fileURLToPath(ROOT),
      encoding: "utf8",
    })
      .split("\n")
      .filter((file) => file !== "");
    expect(files).toContain(".github/workflows/ci.yml");
    expect(files.flatMap((file) => workflowWiringOffences(file, read(file)))).toEqual([]);
    // it reads what it should: both paths filter steps, and the jobs that run on them
    const ci = parseWorkflowWiring(read(".github/workflows/ci.yml"));
    expect(ci.filter((job) => job.steps.some((s) => s.filters !== undefined)).map((job) => job.id)).toEqual([
      "scope",
      "changes",
    ]);
    expect(ci.find((job) => job.id === "e2e")?.if).toBe("needs.scope.outputs.e2e == 'true'");
  });

  it("fails a filter that feeds nothing, an output no job reads, and a condition on an output that isn't there", () => {
    const workflow = (filters: string, pick: string, jobIf: string) => `
jobs:
  scope:
    runs-on: ubuntu-latest
    outputs:
      e2e: \${{ steps.pick.outputs.e2e }}
    steps:
      - id: filter
        uses: dorny/paths-filter@0000000000000000000000000000000000000000
        with:
          filters: |
${filters}
      - id: pick
        env:
          E2E: \${{ steps.filter.outputs.e2e == 'true' }}
        run: |
${pick}
  e2e:
    needs: scope
    if: ${jobIf}
    runs-on: ubuntu-latest
`;
    const filters = "            e2e:\n              - e2e/**";
    const pick = '          echo "e2e=$E2E" >> "$GITHUB_OUTPUT"';
    expect(workflowWiringOffences("w.yml", workflow(filters, pick, "needs.scope.outputs.e2e == 'true'"))).toEqual([]);
    expect(
      workflowWiringOffences(
        "w.yml",
        workflow(`${filters}\n            docs:\n              - docs/**`, pick, "needs.scope.outputs.e2e == 'true'"),
      ),
    ).toEqual(["w.yml: jobs.scope: paths filter docs feeds nothing"]);
    expect(
      workflowWiringOffences("w.yml", workflow(filters, "          echo hi", "needs.scope.outputs.e2e == 'true'")),
    ).toEqual(["w.yml: jobs.scope: env E2E is never used by its script"]);
    expect(workflowWiringOffences("w.yml", workflow(filters, pick, "needs.scope.outputs.browser == 'true'"))).toEqual([
      "w.yml: jobs.scope: output e2e is read by no job",
      "w.yml: jobs.e2e reads needs.scope.outputs.browser, which that job doesn't have",
    ]);
    expect(() => parsePathsFilters(["e2e:", "  - integrations/{gtm,shopify}/**"])).toThrow("can't match");
  });

  // AGENTS.md: a test that reads another package's files without depending on
  // it needs those paths in the scope job's filters.
  it("runs a package's tests when a file they read in another package changes", () => {
    const { offences, reads, jobs } = scopeOffences(read(".github/workflows/ci.yml"));
    expect(jobs).toEqual(["e2e", "frameworks"]);
    // helpers and configs, folders joined onto the repository's root, a server's cwd, extensionless imports
    expect(reads).toEqual(
      expect.arrayContaining([
        "e2e/frameworks/pack.ts -> packages/web",
        "e2e/servers.ts -> backend",
        "e2e/tests/cli.spec.ts -> packages/cli",
        "widget/src/wordpress-plugin.test.ts -> integrations/wordpress",
        "integrations/segment/test/destination.test.ts -> widget/src/lib/config.ts",
        "packages/cli/src/skill.test.ts -> e2e/tests/cli.spec.ts",
      ]),
    );
    expect(offences).toEqual([]);
  });

  it("fails a read a filter misses, and a filter pattern nothing reads", () => {
    const ci = read(".github/workflows/ci.yml");
    const without = ci.replace("              - integrations/gtm/**\n", "");
    expect(without).not.toBe(ci);
    expect(scopeOffences(without).offences).toEqual([
      "widget/src/gtm-template.test.ts reads integrations/gtm/template.tpl, and a change to it doesn't run @tellfix/widget's tests (jobs.test)",
    ]);
    const extra = ci.replace(
      "              - deploy/Caddyfile\n",
      "              - deploy/Caddyfile\n              - deploy/nothing/**\n",
    );
    expect(scopeOffences(extra).offences).toEqual([
      "scope's backend filter lists deploy/nothing/**, which nothing in backend reads",
    ]);
  });

  it("triggers cli-install.yml on transitive CLI workspace dependencies, root configs, and setup action", () => {
    const dirOf = new Map([...PUBLISHED, ...PRIVATE].map((dir) => [manifest(dir).name, dir]));
    const workspaceDeps = new Set(["packages/cli", "packages/import"]);
    for (const dir of workspaceDeps) {
      const m = manifest(dir);
      for (const [name, spec] of Object.entries({ ...m.dependencies, ...m.devDependencies, ...m.peerDependencies })) {
        if (!spec.startsWith("workspace:")) continue;
        const dep = dirOf.get(name);
        if (dep !== undefined) workspaceDeps.add(dep);
      }
    }
    const required = [
      ...[...workspaceDeps].map((dir) => `${dir}/**`),
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "tsconfig.base.json",
      ".github/actions/setup/**",
      ".github/workflows/cli-install.yml",
    ];
    const missingPaths = (source: string) => {
      const lines = source.split(/\r?\n/).filter((line) => !/^\s*#/.test(line));
      const on = linesUnder(lines, /^on:\s*$/) ?? [];
      const pr = linesUnder(on, /^\s*pull_request:\s*$/) ?? [];
      const paths = (linesUnder(pr, /^\s*paths:\s*$/) ?? [])
        .map((line) => /^\s*-\s+(.+)$/.exec(line)?.[1])
        .filter((item): item is string => item !== undefined)
        .map((item) => item.replace(/\s+#.*$/, "").replace(/^(["'])(.*)\1$/, "$2"));
      return required.filter((path) => !paths.includes(path));
    };

    const workflow = read(".github/workflows/cli-install.yml");
    expect(missingPaths(workflow)).toEqual([]);

    const withoutShared = workflow.replace("      - packages/shared/**\n", "");
    expect(withoutShared).not.toBe(workflow);
    expect(missingPaths(withoutShared)).toEqual(["packages/shared/**"]);
  });
});
