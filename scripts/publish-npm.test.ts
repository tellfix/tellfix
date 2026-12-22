// scripts/publish-npm.mjs: what it publishes, and when. Run with `pnpm test:repo`.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  PACKAGES,
  checkLicences,
  checkoutRefusal,
  distTag,
  entryPoints,
  isPublished,
  pack,
  packProblems,
  pending,
  waitUntilListed,
} from "./publish-npm.mjs";

const ROOT = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");

/** An `npm` that answers with this and records what it was asked. */
function fakeNpm(status: number, stdout = "", stderr = "") {
  const calls: string[][] = [];
  const run = (args: string[]) => {
    calls.push(args);
    return { status, stdout, stderr };
  };
  return { run, calls };
}

describe("whether a version is on npm", () => {
  it("is when npm names it", () => {
    const npm = fakeNpm(0, "0.5.0\n");
    expect(isPublished("@tellfix/web", "0.5.0", npm.run)).toBe(true);
    expect(npm.calls).toEqual([["view", "@tellfix/web@0.5.0", "version"]]);
  });

  it("is not when npm answers 404, for a new version or a new package", () => {
    const stderr = "npm error code E404\nnpm error 404 No match found for version 0.5.1\n";
    expect(isPublished("@tellfix/web", "0.5.1", fakeNpm(1, "", stderr).run)).toBe(false);
    expect(isPublished("@tellfix/web", "0.5.1", fakeNpm(0, "").run)).toBe(false);
  });

  it("stops on any other failure rather than publish blind", () => {
    const npm = fakeNpm(1, "", "npm error code ECONNREFUSED\n");
    expect(() => isPublished("@tellfix/web", "0.5.1", npm.run)).toThrow(/Could not tell whether @tellfix\/web@0\.5\.1/);
    expect(() => pending(npm.run)).toThrow(/Could not tell whether/);
  });

  it("lists the packages whose version npm doesn't have", () => {
    const run = (args: string[]) =>
      args[1]?.startsWith("@tellfix/cli@")
        ? { status: 1, stdout: "", stderr: "npm error code E404\n" }
        : { status: 0, stdout: "0.5.0\n", stderr: "" };
    expect(pending(run)).toEqual(["packages/cli"]);
    expect(pending(fakeNpm(0, "0.5.0\n").run)).toEqual([]);
  });

  it("after a publish, waits for npm to list it and rides out registry errors", () => {
    let calls = 0;
    const flaky = () => {
      calls++;
      if (calls === 1) return { status: 1, stdout: "", stderr: "npm error code ECONNRESET\n" };
      if (calls === 2) return { status: 1, stdout: "", stderr: "npm error code E404\n" };
      return { status: 0, stdout: "0.5.1\n", stderr: "" };
    };
    expect(waitUntilListed("@tellfix/web", "0.5.1", { run: flaky, delayMs: 1 })).toBe(true);
    expect(calls).toBe(3);
    const never = fakeNpm(1, "", "npm error code E404\n");
    expect(waitUntilListed("@tellfix/web", "0.5.1", { run: never.run, attempts: 3, delayMs: 1 })).toBe(false);
    expect(never.calls).toHaveLength(3);
  });
});

describe("how a version goes out", () => {
  it("sends a pre-release out as next, never as latest", () => {
    expect(distTag("0.5.1")).toBe("latest");
    expect(distTag("0.6.0-beta.1")).toBe("next");
  });

  it("publishes by hand only from a clean checkout of origin/main", () => {
    const clean = { status: "", branch: "main", head: "abc", main: "abc" };
    expect(checkoutRefusal(clean)).toBeNull();
    expect(checkoutRefusal({ ...clean, status: " M packages/web/src/index.ts" })).toMatch(/working tree has changes/);
    expect(checkoutRefusal({ ...clean, branch: "feat/x" })).toMatch(/On feat\/x, not main/);
    expect(checkoutRefusal({ ...clean, branch: "" })).toMatch(/detached HEAD/);
    expect(checkoutRefusal({ ...clean, head: "def" })).toMatch(/not at origin\/main/);
  });
});

describe("what a packed package may hold", () => {
  const web = {
    main: "./dist/index.js",
    types: "./dist/index.d.ts",
    exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } },
    dependencies: { rrweb: "^2.1.0" },
  };

  it("passes entry points in dist/ that are in the tarball", () => {
    expect(packProblems(web, ["package.json", "dist/index.js", "dist/index.d.ts", "README.md"])).toEqual([]);
    expect(entryPoints({ bin: { tellfix: "./dist/bin.js" } })).toEqual(["./dist/bin.js"]);
  });

  it("refuses the workspace's ./src exports, source files, missing builds and workspace: versions", () => {
    const problems = packProblems(
      {
        ...web,
        exports: { ".": { types: "./src/index.ts", default: "./dist/index.js" } },
        dependencies: { "@tellfix/shared": "workspace:*" },
      },
      ["package.json", "dist/index.js", "src/index.ts"],
    );
    expect(problems).toEqual([
      "points at ./dist/index.d.ts, which is not in the tarball",
      "points at ./src/index.ts, outside dist/",
      "ships its source: src/index.ts",
      "dependencies keeps @tellfix/shared@workspace:*",
    ]);
    expect(packProblems({}, [])).toEqual(["names no entry point (main, types, bin or exports)"]);
  });

  it("rejects hosted-only terms, incomplete licences and missing widget notices", () => {
    const dir = fileURLToPath(new URL("packages/web", ROOT));
    const manifest = { name: "@tellfix/web", license: "MIT" };
    const mit = read("packages/web/LICENSE");
    expect(() => checkLicences(dir, { ...manifest, license: "SEE LICENSE IN LICENSE" }, () => mit)).toThrow(/manifest/);
    for (const licence of [undefined, "All rights reserved.", "MIT License\n"]) {
      expect(() => checkLicences(dir, manifest, () => licence)).toThrow(/packed LICENSE/);
    }
    expect(() => checkLicences(dir, manifest, (file) => (file === "LICENSE" ? mit : undefined))).toThrow(
      /THIRD_PARTY_NOTICES/,
    );
  });

  // Even without a build, pack checks the licences pnpm actually ships.
  it.each(PACKAGES)("packs %s with its dist/ entry points and none of its source", (dir) => {
    const packed = pack(fileURLToPath(new URL(dir, ROOT)));
    rmSync(packed.out, { recursive: true, force: true });
    expect(existsSync(packed.tarball)).toBe(false);
    expect(packed.manifest.name).toBe(JSON.parse(read(`${dir}/package.json`)).name);
    expect(packed.manifest.license).toBe("MIT");
    expect(packed.files).toContain("LICENSE");
    if (dir === "packages/web") expect(packed.files).toContain("THIRD_PARTY_NOTICES");
    expect(entryPoints(packed.manifest).length).toBeGreaterThan(0);
    expect(packProblems(packed.manifest, packed.files, { built: false })).toEqual([]);
  });
});

describe("how it is run", () => {
  it("publishes the packages the workspace rules allow, and the manual release goes through it", () => {
    expect(PACKAGES).toEqual(["packages/web", "packages/cli"]);
    expect(JSON.parse(read("package.json")).scripts.release).toBe(
      "node scripts/guards.mjs release && pnpm verify && node scripts/publish-npm.mjs",
    );
  });

  const ci = read(".github/workflows/ci.yml");
  /** A job in ci.yml: from its name up to the next job, or the end of the file. */
  const job = (name: string) => {
    const start = ci.indexOf(`\n  ${name}:\n`);
    expect(start).toBeGreaterThan(-1);
    const rest = ci.slice(start + 1);
    const end = rest.slice(1).search(/\n {2}[a-z-]+:\n/);
    return end === -1 ? rest : rest.slice(0, end + 1);
  };

  it("runs in CI on a GitHub-hosted runner, the only kind npm's trusted publishing takes", () => {
    const body = job("publish-npm");
    expect(body).toContain("runs-on: ubuntu-latest");
    expect(body).toContain("id-token: write");
    expect(body).toContain("name: npm");
    expect(body).toContain("node scripts/publish-npm.mjs");
    expect(body).toContain("needs.npm-pending.outputs.pending == 'true'");
    expect(body).toContain("github.repository == 'tellfix/tellfix'");
    // the OIDC token is granted per job, never to the whole workflow
    expect(ci.slice(0, ci.indexOf("\njobs:\n"))).not.toContain("id-token");
  });

  it("asks npm on every push to main, not only on one that bumps a version", () => {
    const body = job("npm-pending");
    expect(body).toContain("github.ref == 'refs/heads/main'");
    expect(body).toContain("github.event_name != 'pull_request'");
    expect(body).not.toContain("paths-filter");
    expect(body).not.toContain("id-token");
    expect(body).toContain("node scripts/publish-npm.mjs --pending");
  });
});
