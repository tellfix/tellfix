import { createHmac, randomUUID } from "node:crypto";
import { vi } from "vitest";

import { app } from "../src/app.ts";
import { testEnv } from "./env.ts";

export interface GithubCall {
  method: string;
  path: string;
  body: unknown;
}

type Reply = { status: number; body?: unknown };
/** A reply, or one that does something first (such as changing a report while the call is in flight). */
type Answer = () => Reply | Promise<Reply>;

const GITHUB_HOSTS = new Set(["github.com", "api.github.com"]);

/** Stubs global fetch with a minimal GitHub API. Returns the recorded calls.
 *  Requests to any other host go to the real fetch, so a store that talks
 *  HTTP (Convex) keeps working. */
export function fakeGithub(
  opts: {
    createIssue?: () => Reply;
    setIssueState?: Answer;
    getIssue?: Answer;
    userInstallationIds?: number[];
  } = {},
) {
  const calls: GithubCall[] = [];
  /** Each issue's state, as PATCHes and `setIssue` leave it; open until then. */
  const issueStates = new Map<number, { state: "open" | "closed"; state_reason: string | null }>();
  let issueNumber = 0;
  const createIssue =
    opts.createIssue ??
    (() => {
      issueNumber += 1;
      return {
        status: 201,
        body: { number: issueNumber, html_url: `https://github.com/acme/web/issues/${issueNumber}` },
      };
    });

  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!GITHUB_HOSTS.has(url.host)) return realFetch(input, init);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: url.pathname + url.search, body });

    let reply: Reply = { status: 404, body: { message: "Not Found" } };
    if (url.host === "github.com" && url.pathname === "/login/oauth/access_token") {
      reply =
        (body as { code?: string } | undefined)?.code === "good-code"
          ? { status: 200, body: { access_token: "ghu_test" } }
          : { status: 200, body: { error: "bad_verification_code", error_description: "bad code" } };
    } else if (url.pathname === "/user/installations") {
      const ids = opts.userInstallationIds ?? [4242];
      reply = {
        status: 200,
        body: {
          total_count: ids.length,
          installations: ids.map((id) => ({ id, account: { login: "acme", type: "Organization" } })),
        },
      };
    } else if (/^\/app\/installations\/\d+\/access_tokens$/.test(url.pathname)) {
      reply = {
        status: 201,
        body: { token: "ghs_test", expires_at: new Date(Date.now() + 3_600_000).toISOString() },
      };
    } else if (method === "POST" && /^\/repos\/[^/]+\/[^/]+\/issues$/.test(url.pathname)) {
      reply = createIssue();
    } else if (method === "PATCH" && /^\/repos\/[^/]+\/[^/]+\/issues\/\d+$/.test(url.pathname)) {
      reply = (await opts.setIssueState?.()) ?? { status: 200, body: {} };
      if (reply.status === 200) {
        const { state, state_reason } = body as { state: "open" | "closed"; state_reason?: string };
        issueStates.set(Number(url.pathname.split("/").pop()), { state, state_reason: state_reason ?? null });
      }
    } else if (method === "GET" && /^\/repos\/[^/]+\/[^/]+\/issues\/\d+$/.test(url.pathname)) {
      const number = Number(url.pathname.split("/").pop());
      reply = (await opts.getIssue?.()) ?? {
        status: 200,
        body: { number, ...(issueStates.get(number) ?? { state: "open", state_reason: null }) },
      };
    } else if (/^\/app\/installations\/\d+$/.test(url.pathname)) {
      const id = Number(url.pathname.split("/").pop());
      reply = { status: 200, body: { id, account: { login: "acme", type: "Organization" } } };
    } else if (url.pathname === "/installation/repositories") {
      reply = {
        status: 200,
        body: {
          total_count: 1,
          repositories: [{ id: 1, name: "web", full_name: "acme/web", private: true, owner: { login: "acme" } }],
        },
      };
    }
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  });

  return {
    calls,
    issueCalls: () => calls.filter((c) => c.method === "POST" && c.path.endsWith("/issues")),
    /** Opening and closing issues, which status sync does. */
    stateCalls: () => calls.filter((c) => c.method === "PATCH"),
    /** Someone opening or closing an issue on GitHub. */
    setIssue: (number: number, state: "open" | "closed", stateReason: string | null = null) =>
      issueStates.set(number, { state, state_reason: stateReason }),
  };
}

/** Sends `body` to /webhooks/github as GitHub would: signed with the
 *  webhook secret (or `secret`), as event `event`, to the app (or `to`). */
export function sendGithubEvent(
  body: object,
  opts: { event: string; id?: string; secret?: string; to?: Pick<typeof app, "request"> },
) {
  const raw = JSON.stringify(body);
  const sig = createHmac("sha256", opts.secret ?? testEnv.GITHUB_WEBHOOK_SECRET!).update(raw).digest("hex");
  return (opts.to ?? app).request("/webhooks/github", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-event": opts.event,
      "x-github-delivery": opts.id ?? randomUUID(),
      "x-hub-signature-256": `sha256=${sig}`,
    },
    body: raw,
  });
}
