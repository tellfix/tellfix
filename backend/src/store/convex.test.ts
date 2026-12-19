import { readdirSync } from "node:fs";
import { join, relative } from "node:path";

import { convexTest } from "convex-test";
import { beforeAll, vi } from "vitest";

import schema from "../../convex/schema.ts";
import { describeStoreConformance } from "../testing/store-conformance.ts";
import type { ConvexCaller } from "../convex-caller.ts";
import { createConvexStore } from "./convex.ts";

// The Convex store and the functions in convex/, run together in-process with
// convex-test: the same conformance suite as Postgres and the in-memory store,
// without a Convex deployment. convex-test checks every write and every
// function's arguments against the real schema and validators, so a field the
// shared schema gained but convex/validators.ts did not fails here.
// (test/store-conformance.int.test.ts runs the suite against a real local
// deployment with TEST_STORE=convex.)

const SECRET = "convex-test-server-secret";

/** convex/'s modules as convex-test loads them: every function file, and
 *  _generated so it can find the folder. */
const convexDir = join(import.meta.dirname, "../../convex");
const modules: Record<string, () => Promise<unknown>> = Object.fromEntries(
  readdirSync(convexDir, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.(ts|js)$/.test(file) && !file.endsWith(".d.ts"))
    .map((file) => [`./${relative(import.meta.dirname, join(convexDir, file))}`, () => import(join(convexDir, file))]),
);

/** The backend's caller, with convex-test in place of a deployment. */
function caller(): ConvexCaller {
  // convex-test types each call by its function; the caller's own signature
  // already does that, so it is called untyped here
  const t = convexTest(schema, modules) as unknown as {
    query(fn: unknown, args: object): Promise<never>;
    mutation(fn: unknown, args: object): Promise<never>;
  };
  return {
    query: (fn, args) => t.query(fn, { ...args, secret: SECRET }),
    mutation: (fn, args) => t.mutation(fn, { ...args, secret: SECRET }),
  };
}

let store = createConvexStore(caller());

beforeAll(() => {
  vi.stubEnv("TELLFIX_SERVER_SECRET", SECRET);
});

describeStoreConformance("Convex (convex-test)", {
  store: () => store,
  reset: async () => {
    store = createConvexStore(caller());
  },
});
