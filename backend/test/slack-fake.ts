import { vi } from "vitest";

import { testEnv } from "./env.ts";

export interface SlackCall {
  /** The Web API method, like `chat.postMessage`. */
  method: string;
  authorization: string;
  /** The JSON body, or the form's fields. */
  body: Record<string, unknown>;
}

interface Channel {
  id: string;
  name: string;
  is_private: boolean;
  is_member: boolean;
  is_archived: boolean;
}

/** The token the fake's workspace gave out. Nothing else is accepted. */
export const SLACK_TOKEN = "xoxb-fake-token";
export const SLACK_TEAM = { id: "T0ACME", name: "Acme" };

const channel = (id: string, name: string, over: Partial<Channel> = {}): Channel => ({
  id,
  name,
  is_private: false,
  is_member: false,
  is_archived: false,
  ...over,
});

/** What a bot token can see: public channels, and one private channel the
 *  app was invited to. A private one it isn't in doesn't exist, as in Slack. */
const CHANNELS: Channel[] = [
  channel("C0GENERAL", "general", { is_member: true }),
  channel("C0BUGS", "bugs"),
  channel("C0IDEAS", "ideas"),
  channel("G0TRIAGE", "triage", { is_private: true, is_member: true }),
  channel("C0OLDBUGS", "old-bugs", { is_archived: true }),
];

/**
 * Stubs global fetch with the slice of Slack the backend calls, for the
 * workspace Acme (T0ACME). Slack answers a refusal as HTTP 200 with
 * `ok: false`, and so does this. Requests to any other host go to the real
 * fetch. Returns the recorded calls.
 */
export function fakeSlack(
  opts: {
    /** Every call with a token is refused: the app was removed. */
    rejectAll?: boolean;
    /** Merged over what `oauth.v2.access` answers for "good-code". */
    install?: Record<string, unknown>;
    /** `chat.getPermalink` fails, after the message posted. */
    noPermalink?: boolean;
    /** Slack's error code for every call to one method. */
    refuse?: { method: string; error: string };
  } = {},
) {
  const calls: SlackCall[] = [];
  let posted = 0;

  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "slack.com") return realFetch(input, init);
    const headers = new Headers(init?.headers);
    const raw = typeof init?.body === "string" ? init.body : "";
    const body: Record<string, unknown> = (headers.get("content-type") ?? "").startsWith("application/json")
      ? (JSON.parse(raw) as Record<string, unknown>)
      : Object.fromEntries(new URLSearchParams(raw));
    const method = url.pathname.replace(/^\/api\//, "");
    const authorization = headers.get("authorization") ?? "";
    calls.push({ method, authorization, body });
    return new Response(JSON.stringify(route(method, authorization, body)), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });

  function route(method: string, authorization: string, body: Record<string, unknown>): Record<string, unknown> {
    if (method === "oauth.v2.access") {
      const client = `Basic ${btoa(`${testEnv.SLACK_CLIENT_ID}:${testEnv.SLACK_CLIENT_SECRET}`)}`;
      if (authorization !== client) return { ok: false, error: "invalid_client_id" };
      if (body.code !== "good-code") return { ok: false, error: "invalid_code" };
      return {
        ok: true,
        access_token: SLACK_TOKEN,
        token_type: "bot",
        scope: "chat:write,chat:write.public,channels:read,groups:read",
        bot_user_id: "U0BOT",
        app_id: "A0TELLFIX",
        team: SLACK_TEAM,
        enterprise: null,
        is_enterprise_install: false,
        ...opts.install,
      };
    }
    if (opts.rejectAll || authorization !== `Bearer ${SLACK_TOKEN}`) return { ok: false, error: "invalid_auth" };
    if (opts.refuse?.method === method) return { ok: false, error: opts.refuse.error };

    if (method === "conversations.list") {
      return { ok: true, channels: CHANNELS, response_metadata: { next_cursor: "" } };
    }
    if (method === "conversations.info") {
      const found = CHANNELS.find((c) => c.id === body.channel);
      return found ? { ok: true, channel: found } : { ok: false, error: "channel_not_found" };
    }
    if (method === "chat.postMessage") {
      const found = CHANNELS.find((c) => c.id === body.channel);
      if (!found) return { ok: false, error: "channel_not_found" };
      if (found.is_archived) return { ok: false, error: "is_archived" };
      posted += 1;
      return { ok: true, channel: found.id, ts: `1764547200.00010${posted}` };
    }
    if (method === "chat.update") {
      const found = CHANNELS.find((c) => c.id === body.channel);
      if (!found) return { ok: false, error: "channel_not_found" };
      if (!body.ts) return { ok: false, error: "message_not_found" };
      return { ok: true, channel: found.id, ts: String(body.ts) };
    }
    if (method === "chat.getPermalink") {
      if (opts.noPermalink) return { ok: false, error: "message_not_found" };
      const ts = String(body.message_ts).replace(".", "");
      return { ok: true, permalink: `https://acme.slack.com/archives/${String(body.channel)}/p${ts}` };
    }
    return { ok: false, error: "unknown_method" };
  }

  return {
    calls,
    /** Each top-level message posted (excluding thread replies): where, its fallback text and its blocks. */
    messages: () =>
      calls
        .filter((c) => c.method === "chat.postMessage" && !c.body.thread_ts)
        .map((c) => c.body as { channel: string; text: string; blocks: Array<Record<string, unknown>> }),
    /** Each threaded reply posted via `chat.postMessage` with `thread_ts`. */
    threadReplies: () =>
      calls
        .filter((c) => c.method === "chat.postMessage" && Boolean(c.body.thread_ts))
        .map(
          (c) =>
            c.body as {
              channel: string;
              thread_ts: string;
              text: string;
              blocks: Array<Record<string, unknown>>;
            },
        ),
    /** Each message updated in place via `chat.update`. */
    updates: () =>
      calls
        .filter((c) => c.method === "chat.update")
        .map((c) => c.body as { channel: string; ts: string; text: string; blocks: Array<Record<string, unknown>> }),
  };
}
