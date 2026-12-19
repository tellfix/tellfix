// Rules about the workspace as a whole: what each package may depend on, what
// gets published, and that every setting the backend reads is documented.
// Run with `pnpm test:repo` (part of `pnpm verify`).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { posix } from "node:path";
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

  it("never switches a lint rule off: the rule count only goes up", () => {
    const config = JSON.parse(read(".oxlintrc.json")) as { rules: Record<string, unknown> };
    const on = Object.values(config.rules).filter((v) => v === "error" || (Array.isArray(v) && v[0] === "error"));
    // Raise this when a rule comes on; never lower it.
    expect(on.length).toBeGreaterThanOrEqual(MIN_RULES_ON);
  });
});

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
});

describe("typecheck", () => {
  it("checks backend/convex/tsconfig.json as part of @tellfix/backend typecheck", () => {
    const scripts = manifest("backend").scripts ?? {};
    expect(scripts.typecheck).toContain("bun check -p tsconfig.json");
    expect(scripts.typecheck).toContain("bun check -p convex/tsconfig.json");
    expect(scripts["typecheck:convex"]).toBe("bun check -p convex/tsconfig.json");
  });
});

/** Parse `dorny/paths-filter` rules and package mappings from the `scope` job in `.github/workflows/ci.yml`. */
function parseScopeFilters(ci: string): {
  filters: Map<string, string[]>;
  packageFilter: Map<string, string>;
} {
  const start = ci.indexOf("\n  scope:\n");
  const end = ci.indexOf("\n  checks:\n");
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  const scopeJob = ci.slice(start, end);

  const filtersMatch = /filters:\s*\|\n([\s\S]*?)\n\s*- id: pick\b/.exec(scopeJob);
  expect(filtersMatch).not.toBeNull();
  const filters = new Map<string, string[]>();
  let current: string | undefined;
  for (const rawLine of (filtersMatch?.[1] ?? "").split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const key = /^([a-z0-9_-]+):$/.exec(line);
    if (key) {
      current = key[1];
      filters.set(current ?? "", []);
      continue;
    }
    const item = /^-\s+(.+)$/.exec(line);
    if (item && current !== undefined) {
      const pattern = (item[1] ?? "").replace(/\s+#.*$/, "").trim().replace(/^["']|["']$/g, "");
      filters.get(current)?.push(pattern);
    }
  }

  const packageFilter = new Map<string, string>();
  for (const m of scopeJob.matchAll(/\[\s*"\$([A-Z0-9_]+)"\s*=\s*true\s*\]\s*&&\s*packages="\$packages --filter=([^"\s]+)"/g)) {
    const filterName = (m[1] ?? "").toLowerCase();
    const pkgName = m[2] ?? "";
    if (filterName !== "" && pkgName !== "") packageFilter.set(pkgName, filterName);
  }
  // e2e runs in its own job gated on scope.e2e rather than pnpm $PACKAGES.
  if (filters.has("e2e")) packageFilter.set("@tellfix/e2e", "e2e");

  return { filters, packageFilter };
}

/** Match a repo-relative POSIX path against a `dorny/paths-filter` glob pattern. */
function matchesFilterPattern(filePath: string, pattern: string): boolean {
  const regexSource = pattern.replace(/\*\*\/|\/\*\*$|\*\*|\*|\?|[.+^${}()|[\]\\]/g, (token) => {
    if (token === "**/") return "(?:.*/)?";
    if (token === "/**") return "/.*";
    if (token === "**") return ".*";
    if (token === "*") return "[^/]*";
    if (token === "?") return "[^/]";
    return `\\${token}`;
  });
  return new RegExp(`^${regexSource}$`).test(filePath);
}

/** Extract cross-package file paths and directory scans referenced by a tracked test file. */
function findCrossPackageRefs(testFile: string, pkgDir: string): string[] {
  const source = read(testFile);
  const testDir = posix.dirname(testFile);
  const refs = new Set<string>();

  const addIfCrossPackage = (resolved: string) => {
    const clean = posix.normalize(resolved).replace(/\/+$/, "");
    if (clean === "" || clean === "." || clean.startsWith("..")) return;
    if (clean === pkgDir || clean.startsWith(`${pkgDir}/`)) return;
    if (!existsSync(new URL(clean, ROOT))) return;
    refs.add(clean);
  };

  // Static relative path literals starting with `../` (imports, readFileSync, new URL, join, vi.mock, etc.).
  for (const line of source.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) continue;
    for (const m of line.matchAll(/["'`]((?:\.\.\/)+[^"'`$\n?#]*)/g)) {
      const rel = m[1] ?? "";
      if (rel === "") continue;
      addIfCrossPackage(posix.join(testDir, rel));
    }
  }

  // Directory scans via `git grep ... -- <paths...>` or `git ls-files ... -- <paths...>`.
  for (const m of source.matchAll(/["']git["']\s*,\s*\[\s*["'](?:grep|ls-files)["'][^\]]*?["']--["']\s*,([^\]]+)\]/g)) {
    const args = m[1] ?? "";
    for (const arg of args.matchAll(/["']([^"']+)["']/g)) {
      const target = (arg[1] ?? "").replace(/\/+$/, "");
      if (target !== "") addIfCrossPackage(target);
    }
  }

  return [...refs].toSorted();
}

describe("CI scope filters", () => {
  it("covers every cross-package file read and directory scan in workspace tests", () => {
    const allPackages = [...PUBLISHED, ...PRIVATE];
    const nameToDir = new Map<string, string>();
    const dirToName = new Map<string, string>();
    const directDeps = new Map<string, Set<string>>();

    for (const dir of allPackages) {
      const m = manifest(dir);
      nameToDir.set(m.name, dir);
      dirToName.set(dir, m.name);
    }
    for (const dir of allPackages) {
      const m = manifest(dir);
      const depDirs = new Set<string>();
      for (const depName of [
        ...Object.keys(m.dependencies ?? {}),
        ...Object.keys(m.devDependencies ?? {}),
        ...Object.keys(m.peerDependencies ?? {}),
      ]) {
        const depDir = nameToDir.get(depName);
        if (depDir !== undefined) depDirs.add(depDir);
      }
      directDeps.set(dir, depDirs);
    }

    const transitiveDeps = (startDir: string): Set<string> => {
      const visited = new Set<string>([startDir]);
      const queue = [startDir];
      while (queue.length > 0) {
        const current = queue.pop();
        if (current === undefined) continue;
        for (const next of directDeps.get(current) ?? []) {
          if (!visited.has(next)) {
            visited.add(next);
            queue.push(next);
          }
        }
      }
      return visited;
    };

    const { filters, packageFilter } = parseScopeFilters(read(".github/workflows/ci.yml"));
    const everythingPatterns = filters.get("everything") ?? [];
    expect(filters.get("widget")?.length ?? 0).toBeGreaterThan(0);

    const testFiles = execFileSync("git", ["ls-files", "*.test.ts", "*.test.tsx", "*.spec.ts"], {
      cwd: fileURLToPath(ROOT),
      encoding: "utf8",
    })
      .split("\n")
      .filter((file) => file !== "");

    const isFileCovered = (filePath: string, depDirs: Set<string>, filterPatterns: string[]): boolean => {
      for (const depDir of depDirs) {
        if (filePath === depDir || filePath.startsWith(`${depDir}/`)) return true;
      }
      return filterPatterns.some((pattern) => matchesFilterPattern(filePath, pattern));
    };

    let checkedRefs = 0;
    const offences: string[] = [];

    for (const testFile of testFiles) {
      const pkgDir = allPackages.find((dir) => testFile.startsWith(`${dir}/`));
      if (pkgDir === undefined) continue;
      const pkgName = dirToName.get(pkgDir) ?? pkgDir;
      const depDirs = transitiveDeps(pkgDir);
      const filterName = packageFilter.get(pkgName);
      const filterPatterns = [...everythingPatterns, ...(filterName !== undefined ? (filters.get(filterName) ?? []) : [])];

      for (const target of findCrossPackageRefs(testFile, pkgDir)) {
        checkedRefs += 1;
        const targetUrl = new URL(target, ROOT);
        const isDir = statSync(targetUrl).isDirectory();
        if (!isDir) {
          if (!isFileCovered(target, depDirs, filterPatterns)) {
            const where = filterName !== undefined ? `scope.${filterName} filter` : `scope filter for ${pkgName}`;
            offences.push(`${testFile} -> ${target} (missing from .github/workflows/ci.yml ${where})`);
          }
          continue;
        }

        // If the directory contains workspace packages (e.g. `packages`), check each child package's
        // source tree so adding a new package under it fails unless covered by deps or scope filters.
        const childPackages = allPackages.filter((dir) => dir.startsWith(`${target}/`));
        const probes =
          childPackages.length > 0
            ? childPackages.map((child) => (existsSync(new URL(`${child}/src`, ROOT)) ? `${child}/src/__probe__` : `${child}/__probe__`))
            : [`${target}/__probe__`];

        for (const probe of probes) {
          if (!isFileCovered(probe, depDirs, filterPatterns)) {
            const uncovered = probe.replace(/\/__probe__$/, "");
            const where = filterName !== undefined ? `scope.${filterName} filter` : `scope filter for ${pkgName}`;
            offences.push(`${testFile} -> ${uncovered} (via ${target}, missing from .github/workflows/ci.yml ${where})`);
          }
        }
      }
    }

    expect(checkedRefs).toBeGreaterThan(10);
    expect(offences).toEqual([]);
  });
});
