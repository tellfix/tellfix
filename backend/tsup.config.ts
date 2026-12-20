import { defineConfig } from "tsup";

export default defineConfig({
  // index.ts: the Node server. azure.ts: the Azure Functions app (package.json "main").
  // crop-worker.ts: Node worker_threads entry for off-main-thread PNG cropping.
  entry: {
    index: "src/index.ts",
    azure: "src/azure.ts",
    "crop-worker": "src/lib/crop-worker.ts",
  },
  format: ["esm"],
  target: "node22",
  clean: true,
  // The workspace packages resolve to TS source inside the monorepo, so they
  // must be bundled in rather than left as external imports.
  noExternal: ["@tellfix/shared", "@tellfix/pricing", "@tellfix/server", "@tellfix/integrations", "@tellfix/cli"],
});
