import { execFile } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { promisify } from "node:util";
import { serve } from "@hono/node-server";
import { expect, it, vi } from "vitest";

import { createApp } from "../src/create-app.ts";
import { fromEnv } from "../src/from-env.ts";
import { getStore } from "../src/store/index.ts";
import { authCookie, makeProject, makeUser } from "./helpers.ts";

// Requires Swift 6 on macOS. Serve the actual ingest handler on an ephemeral
// loopback port with the test worker's local store and a fake transcriber.
it.runIf(process.env.TELLFIX_TEST_IOS === "1")(
  "reads a Swift upload and its crop back through the API",
  async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const app = createApp({ ...fromEnv(), transcriber: { transcribe: async () => "Checkout is broken" } });
    const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing local port");
      const { stdout } = await promisify(execFile)("swift", ["test", "--filter", "localIngest"], {
        cwd: join(import.meta.dirname, "../../mobile/ios"),
        env: { ...process.env, TELLFIX_LOCAL_PORT: String(address.port), TELLFIX_LOCAL_KEY: project.key },
      });
      const id = stdout.match(/Tellfix local issue (\S+)/)?.[1];
      expect(id).toBeTruthy();
      expect(await getStore().issues.countForProject(project.id)).toBe(1);
      const cookie = await authCookie(user.id);
      await vi.waitFor(
        async () => {
          const result = await app.request(`/api/issues/${id}`, { headers: { cookie } });
          expect(result.status).toBe(200);
          expect(await result.json()).toMatchObject({
            kind: "bug",
            metadata: { platform: "ios", app: { id: "com.acme.app" }, device: { network: "wifi" } },
            region: { x: 24, y: 640, width: 342, height: 56 },
            audio: { mime: "audio/mp4", transcript: "Checkout is broken" },
            crop: { key: expect.stringContaining("crop.png") },
          });
        },
        { timeout: 5000 },
      );
    } finally {
      server.close();
    }
  },
  120000,
);
