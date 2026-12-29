// The boundary rules in .oxlintrc.json, proved by breaking each one. A probe
// file is dropped where the rule applies, the linter runs once over all of
// them, and each probe must fail (or pass) as expected. This catches a config
// edit that quietly turns a rule off: `no-restricted-imports` and
// `typescript/no-restricted-imports` are one rule here, so a second override
// of either replaces the first's options for the files they share.
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

type Probe = { dir: string; code: string; fires: boolean };

// `dir` is where the probe sits; the rule it tests is scoped by path.
const PROBES: Probe[] = [
  { dir: "backend/src/routes", code: `import { env } from "../env.ts";`, fires: true },
  { dir: "backend/src/routes", code: `import { sql } from "drizzle-orm";`, fires: true },
  { dir: "backend/src/routes", code: `import * as schema from "../db/schema/index.ts";`, fires: true },
  { dir: "backend/src/routes", code: `export const port = process.env.PORT;`, fires: true },
  { dir: "backend/src/routes", code: `import type { Env } from "../env.ts";`, fires: false },
  { dir: "backend/src/db", code: `import { sql } from "drizzle-orm";`, fires: false },
  { dir: "backend/src/db", code: `import { env } from "../env.ts";`, fires: true },
  { dir: "backend/test", code: `import { getDb } from "../src/db/client.ts";`, fires: true },
  { dir: "backend/convex", code: `import { query } from "./_generated/server";`, fires: true },
  { dir: "backend/convex", code: `export const f = (ctx: any, id: any) => ctx.db.get(id);`, fires: true },
  { dir: "backend/convex", code: `export const f = (ctx: any, id: any) => ctx.db.delete(id);`, fires: true },
  { dir: "backend/convex", code: `export const f = (ctx: any, id: any) => ctx.db.patch(id, {});`, fires: true },
  { dir: "backend/convex", code: `export const f = (ctx: any, id: any) => ctx.db.replace(id, {});`, fires: true },
  { dir: "backend/convex", code: `export const f = (db: any, id: any) => db.get(id);`, fires: true },
  { dir: "backend/convex", code: `export const f = (db: any, id: any) => db.delete(id);`, fires: true },
  { dir: "backend/convex", code: `export const f = (db: any, id: any) => db.patch(id, {});`, fires: true },
  { dir: "backend/convex", code: `export const f = (db: any, id: any) => db.replace(id, {});`, fires: true },
  { dir: "backend/convex", code: `export const f = (ctx: any, id: any) => ctx.db.get("users", id);`, fires: false },
  { dir: "backend/convex", code: `export const f = (ctx: any, id: any) => ctx.db.delete("users", id);`, fires: false },
  {
    dir: "backend/convex",
    code: `export const f = (ctx: any, id: any) => ctx.db.patch("users", id, {});`,
    fires: false,
  },
  {
    dir: "backend/convex",
    code: `export const f = (ctx: any, id: any) => ctx.db.replace("users", id, {});`,
    fires: false,
  },
  { dir: "backend/convex", code: `export const f = (db: any, id: any) => db.patch("users", id, {});`, fires: false },
  { dir: "backend/convex", code: `export const f = (db: any, id: any) => db.delete("users", id);`, fires: false },
  { dir: "packages/cli/src/commands", code: `import { readFileSync } from "node:fs";`, fires: true },
  { dir: "packages/cli/src/commands", code: `export const argv = process.argv;`, fires: true },
  { dir: "packages/cli/src/commands", code: `import { INTEGRATION_PROVIDERS } from "@tellfix/shared";`, fires: false },
  { dir: "packages/cli/src/commands", code: `import type { Issue } from "@tellfix/shared";`, fires: false },
  { dir: "packages/core/src", code: `import { record } from "rrweb";`, fires: true },
  { dir: "packages/core/src", code: `import type { eventWithTime } from "rrweb";`, fires: false },
  { dir: "packages/core/src", code: `import { useState } from "react";`, fires: true },
  { dir: "packages/core/src", code: `import { jsx } from "react/jsx-runtime";`, fires: true },
  { dir: "packages/core/src", code: `import { record } from "@rrweb/record";`, fires: true },
  { dir: "packages/integrations/src", code: `import { createHmac } from "node:crypto";`, fires: true },
  { dir: "packages/server/src", code: `import { Hono } from "hono";`, fires: true },
  { dir: "widget/src/components", code: `import { useDraft } from "@tellfix/react";`, fires: true },
  { dir: "packages/web/src", code: `import { Composer } from "@tellfix/widget/ui";`, fires: true },
  { dir: "packages/web/src", code: `import { MarkupOverlay } from "./markup.ts";`, fires: true },
  { dir: "packages/web/src", code: `import type { ComposerProps } from "@tellfix/widget/ui";`, fires: false },
  { dir: "packages/web/src", code: `import { mount } from "@tellfix/widget";`, fires: false },
  { dir: "dashboard/src/pages", code: `export const load = () => fetch("/api/x");`, fires: true },
  { dir: "dashboard/src/pages", code: `export const load = () => window.fetch("/api/x");`, fires: true },
  { dir: "dashboard/src/pages", code: `export const load = () => globalThis.fetch("/api/x");`, fires: true },
  { dir: "dashboard/src/lib", code: `export const load = () => fetch("/api/x");`, fires: false },
  { dir: "dashboard/src/components", code: `export const x = <select />;`, fires: true },
  {
    dir: "dashboard/src/components",
    code: `export const x = <FooContext.Provider value={1}><div /></FooContext.Provider>;`,
    fires: true,
  },
  {
    dir: "dashboard/src/components",
    code: `export const x = <TooltipPrimitive.Provider><div /></TooltipPrimitive.Provider>;`,
    fires: false,
  },
  { dir: "dashboard/src/lib", code: `export const x = createElement(FooContext.Provider, { value: 1 });`, fires: true },
  {
    dir: "widget/src/components",
    code: `export const x = <FooContext.Provider value={1}><div /></FooContext.Provider>;`,
    fires: true,
  },
  {
    dir: "widget/src/components",
    code: `export const x = createElement(FooContext.Provider, { value: 1 });`,
    fires: true,
  },
  {
    dir: "packages/react/src",
    code: `export const x = createElement(FooContext.Provider, { value: 1 });`,
    fires: true,
  },
];

const files = PROBES.map((probe, i) => {
  const ext = probe.dir.startsWith("backend/test") ? ".int.test.ts" : probe.dir.includes("components") ? ".tsx" : ".ts";
  return `${probe.dir}/lint-probe-${i}${ext}`;
});

const removeProbes = () => {
  for (const file of files) rmSync(`${ROOT}${file}`, { force: true });
};
// A run cut short leaves its probes behind; .gitignore keeps them out of commits.
beforeAll(removeProbes);
afterAll(removeProbes);

describe("boundary lint rules", () => {
  it("fail every probe that breaks one, and only those", () => {
    PROBES.forEach((probe, i) => writeFileSync(`${ROOT}${files[i]}`, `${probe.code}\n`));
    // process.execPath is the workspace's pinned bun when run through pnpm.
    // JSON, because the text layout differs by platform (one line on macOS, a
    // code frame on Linux).
    const run = spawnSync(process.execPath, ["lint", "--type-aware", "--format=json", ...files], {
      cwd: ROOT,
      encoding: "utf8",
    });
    const report = JSON.parse(run.stdout) as { diagnostics: { filename: string; code: string }[] };
    const fired = new Set(
      report.diagnostics.filter((d) => d.code.startsWith("eslint(no-restricted")).map((d) => d.filename),
    );
    const results = PROBES.map((probe, i) => ({
      code: `${probe.dir}: ${probe.code}`,
      fires: fired.has(files[i] ?? ""),
    }));
    expect(results).toEqual(PROBES.map((probe) => ({ code: `${probe.dir}: ${probe.code}`, fires: probe.fires })));
  });
});
