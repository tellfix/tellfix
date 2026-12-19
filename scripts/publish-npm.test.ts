// scripts/publish-npm.mjs: what it publishes, and when. Run with `pnpm test:repo`.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PACKAGES, entryPoints, isPublished, pack, packProblems } from "./publish-npm.mjs";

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
      { ...web, exports: { ".": { types: "./src/index.ts", default: "./dist/index.js" } }, dependencies: { "@tellfix/shared": "workspace:*" } },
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

  // The real packs, unbuilt: checks the manifests pnpm writes into them.
  it.each(PACKAGES)("packs %s with its dist/ entry points and none of its source", (dir) => {
    const packed = pack(new URL(dir, ROOT).pathname);
    expect(packed.manifest.name).toBe(JSON.parse(read(`${dir}/package.json`)).name);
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

  it("runs in CI on a GitHub-hosted runner, the only kind npm's trusted publishing takes", () => {
    const ci = read(".github/workflows/ci.yml");
    const start = ci.indexOf("\n  publish-npm:\n");
    expect(start).toBeGreaterThan(-1);
    // up to the next job, or the end of the file
    const job = ci.slice(start + 1);
    const end = job.slice(1).search(/\n {2}[a-z-]+:\n/);
    const body = end === -1 ? job : job.slice(0, end + 1);
    expect(body).toContain("runs-on: ubuntu-latest");
    expect(body).toContain("id-token: write");
    expect(body).toContain("name: npm");
    expect(body).toContain("node scripts/publish-npm.mjs");
    // the OIDC token is this job's alone
    expect(ci.match(/id-token: write/g)).toHaveLength(1);
  });
});
