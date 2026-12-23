import type { Issue, Project } from "@tellfix/shared";

import type { Fetch } from "../api.ts";

// A server that is a function, and reports and projects to fill it with.

export const URL = "https://app.tellfix.app";

export interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

export type Answer = { status: number; body?: unknown; bytes?: Uint8Array } | Error;

export function fakeFetch(answer: (call: Call) => Answer): Fetch & { calls: Call[] } {
  const calls: Call[] = [];
  const fetch = async (input: string, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url: input,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
    };
    calls.push(call);
    const got = answer(call);
    if (got instanceof Error) throw got;
    const payload = got.bytes ? new Uint8Array(got.bytes) : got.body === undefined ? null : JSON.stringify(got.body);
    return new Response(payload, { status: got.status });
  };
  return Object.assign(fetch, { calls });
}

export function issue(over: Partial<Issue> = {}): Issue {
  return {
    id: "iss_1",
    projectId: "prj_1",
    createdAt: "2026-12-10T09:30:00.000Z",
    status: "new",
    priority: "none",
    kind: "bug",
    text: "Checkout button does nothing",
    metadata: {
      url: "https://shop.example.com/checkout",
      title: "Checkout",
      viewport: { width: 1280, height: 800 },
      devicePixelRatio: 2,
      userAgent: "Mozilla/5.0",
      language: "en",
      timezone: "UTC",
      consoleErrors: [],
    },
    ...over,
  };
}

export function project(over: Partial<Project> = {}): Project {
  return {
    id: "prj_1",
    name: "Acme Web",
    key: "pk_1" as Project["key"],
    allowedOrigins: [],
    allowedApps: [],
    team: { id: "team_1", name: "Acme", role: "owner" } as unknown as Project["team"],
    createdAt: "2026-12-01T00:00:00.000Z",
    aiKey: false,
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
    ...over,
  };
}
