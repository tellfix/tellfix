import type { AddressInfo } from "node:net";
import { createConnection } from "node:net";
import { serve, type ServerType } from "@hono/node-server";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Deps } from "../deps.ts";
import type { Storage } from "../storage/types.ts";
import type { ProjectRecord, Store, TeamRecord } from "../store/types.ts";
import type { AppEnv } from "../types.ts";
import { filesRoute } from "./files.ts";

const TEAM_A: TeamRecord = { id: "team-a", name: "Team A", createdAt: new Date(0) };
const TEAM_B: TeamRecord = { id: "team-b", name: "Team B", createdAt: new Date(0) };
const PROJECT_A: ProjectRecord = {
  id: "project-a",
  teamId: TEAM_A.id,
  name: "Project A",
  key: "pk_a",
  allowedOrigins: [],
  allowedApps: [],
  sentryOrg: null,
  aiKey: null,
  emailCapture: "off",
  nameCapture: false,
  sendReceiptEmail: false,
  sendResolutionEmail: false,
  replyToEmail: null,
  showFixedNotice: false,
  resolutionMessage: null,
  teamAlertEmails: [],
  portalEnabled: false,
  portalSlug: null,
  portalShowDeclined: false,
  portalAllowSubmissions: false,
  portalAllowComments: false,
  createdAt: new Date(0),
};
const PROJECT_B: ProjectRecord = {
  id: "project-b",
  teamId: TEAM_B.id,
  name: "Project B",
  key: "pk_b",
  allowedOrigins: [],
  allowedApps: [],
  sentryOrg: null,
  aiKey: null,
  emailCapture: "off",
  nameCapture: false,
  sendReceiptEmail: false,
  sendResolutionEmail: false,
  replyToEmail: null,
  showFixedNotice: false,
  resolutionMessage: null,
  teamAlertEmails: [],
  portalEnabled: false,
  portalSlug: null,
  portalShowDeclined: false,
  portalAllowSubmissions: false,
  portalAllowComments: false,
  createdAt: new Date(0),
};

function rawGet(port: number, rawPath: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port }, () => {
      socket.write(`GET ${rawPath} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
    });
    const chunks: Buffer[] = [];
    socket.on("data", (chunk) => chunks.push(chunk));
    socket.on("error", reject);
    socket.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const [head = "", body = ""] = text.split("\r\n\r\n");
      const statusLine = head.split("\r\n")[0] ?? "";
      const status = Number(statusLine.split(" ")[1] ?? 0);
      resolve({ status, body });
    });
  });
}

describe("GET /api/files/*", () => {
  let server: ServerType | null = null;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server?.close(() => resolve()));
      server = null;
    }
  });

  function makeApp(storageRead: NonNullable<Storage["read"]>) {
    const projectsGet = vi.fn(async (id: string) => {
      if (id === PROJECT_A.id) return PROJECT_A;
      if (id === PROJECT_B.id) return PROJECT_B;
      return null;
    });
    const teamsMembership = vi.fn(async (teamId: string, uid: string) => {
      if (teamId === TEAM_A.id && uid === "user-a") return { role: "member" as const };
      return null;
    });
    const teamsGet = vi.fn(async (teamId: string) => {
      if (teamId === TEAM_A.id) return TEAM_A;
      if (teamId === TEAM_B.id) return TEAM_B;
      return null;
    });

    const store = {
      projects: { get: projectsGet },
      teams: { membership: teamsMembership, get: teamsGet },
    } as unknown as Store;

    const deps = {
      billing: null,
      storage: {
        put: vi.fn(),
        presignGet: vi.fn(),
        read: storageRead,
      },
      store,
    } as unknown as Deps;

    const app = new Hono<AppEnv>();
    app.use("*", async (c, next) => {
      c.set("deps", deps);
      c.set("store", store);
      c.set("authUser", { token: { sub: "user-a", email: "a@example.com" } } as never);
      await next();
    });
    app.route("/api/files", filesRoute);
    return { app, projectsGet };
  }

  async function startServer(app: Hono<AppEnv>): Promise<number> {
    server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => {
      if (server?.listening) resolve();
      else server?.once("listening", () => resolve());
    });
    return (server.address() as AddressInfo).port;
  }

  it("rejects backslash, traversal, null-byte, and non-canonical keys with 404 without calling storage.read", async () => {
    const readSpy = vi.fn(async () => new Uint8Array([1, 2, 3]));
    const { app, projectsGet } = makeApp(readSpy);
    const port = await startServer(app);

    // These reach filesRoute with invalid keys and must be rejected with 404 before projectAccess.
    const invalidKeyPaths = [
      `/api/files/${PROJECT_A.id}/..%5c${PROJECT_B.id}%5cissue%5cfile.txt`,
      `/api/files/${PROJECT_A.id}/..%5c..%5coutside.txt`,
      `/api/files/${PROJECT_A.id}/issue/%00file.txt`,
      `/api/files/${PROJECT_A.id}//file.txt`,
      `/api/files/${PROJECT_A.id}/issue/`,
      `/api/files/`,
    ];

    for (const path of invalidKeyPaths) {
      const res = await rawGet(port, path);
      expect(res.status, `expected 404 for ${path}`).toBe(404);
    }
    expect(projectsGet).not.toHaveBeenCalled();
    expect(readSpy).not.toHaveBeenCalled();

    // Dot segments, raw or percent-encoded, never reach the key check: the URL
    // parser collapses them first. They land on another project's prefix,
    // which projectAccess turns away, or outside the route altogether.
    const dotTraversalPaths = [
      `/api/files/${PROJECT_A.id}/../${PROJECT_B.id}/issue/file.txt`,
      `/api/files/${PROJECT_A.id}/%2e%2e/${PROJECT_B.id}/issue/file.txt`,
      `/api/files/${PROJECT_A.id}/../../outside.txt`,
    ];

    for (const path of dotTraversalPaths) {
      const res = await rawGet(port, path);
      expect(res.status, `expected 404 for ${path}`).toBe(404);
    }
    expect(projectsGet.mock.calls).toEqual([[PROJECT_B.id], [PROJECT_B.id]]);
    expect(readSpy).not.toHaveBeenCalled();
  });

  it("serves valid keys for authorized project members", async () => {
    const bytes = new Uint8Array([137, 80, 78, 71]);
    const readSpy = vi.fn(async () => bytes);
    const { app } = makeApp(readSpy);

    const res = await app.request(`/api/files/${PROJECT_A.id}/issue-1/screenshot.png`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual([137, 80, 78, 71]);
    expect(readSpy).toHaveBeenCalledWith(`${PROJECT_A.id}/issue-1/screenshot.png`);
  });
});
