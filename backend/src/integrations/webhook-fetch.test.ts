import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { dnsResolver, webhookTransport } from "./webhook.ts";
import { pinnedFetch } from "./webhook-fetch.ts";

// A receiver on this machine, reached by the name "localhost", so each request
// goes through the socket's DNS lookup that pinnedFetch checks.

let server: Server;
let base = "";
const seen: { method?: string; headers: Record<string, unknown>; body: string }[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString("utf8")));
    req.on("end", () => {
      seen.push({ method: req.method, headers: req.headers, body });
      switch (req.url) {
        case "/gone":
          res.writeHead(410, { "content-type": "text/plain" }).end("hook deleted");
          break;
        case "/moved":
          res.writeHead(301, { location: "http://169.254.169.254/" }).end();
          break;
        case "/empty":
          res.writeHead(204).end();
          break;
        case "/slow":
          break;
        default:
          res.writeHead(200, { "content-type": "application/json" }).end('{"status":"success"}');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const anywhere = pinnedFetch(() => true);

describe("pinnedFetch", () => {
  it("refuses to connect when the name resolves to a private address", async () => {
    const before = seen.length;
    await expect(pinnedFetch()(`${base}/hook`, { method: "POST", body: "{}" })).rejects.toThrow(
      "has to be a public address",
    );
    expect(seen).toHaveLength(before);
  });

  it("checks every address the connection is made to", async () => {
    const checked: string[] = [];
    const res = await pinnedFetch((a) => checked.push(a) > 0)(`${base}/hook`, { method: "POST", body: "{}" });
    expect(res.status).toBe(200);
    expect(checked.length).toBeGreaterThan(0);
  });

  it("POSTs the headers and body, and returns the answer", async () => {
    const res = await anywhere(`${base}/hook`, {
      method: "POST",
      headers: { "content-type": "application/json", "webhook-id": "msg_1" },
      body: '{"type":"issue.created"}',
    });

    expect(res.ok).toBe(true);
    expect(await res.json()).toEqual({ status: "success" });
    expect(seen.at(-1)).toMatchObject({
      method: "POST",
      headers: { "webhook-id": "msg_1", "content-type": "application/json" },
      body: '{"type":"issue.created"}',
    });
  });

  it("sends a body of bytes as it is", async () => {
    const res = await anywhere(`${base}/upload`, {
      method: "POST",
      body: new TextEncoder().encode("--b\r\nPNG\r\n--b--"),
    });
    expect(res.ok).toBe(true);
    expect(seen.at(-1)?.body).toBe("--b\r\nPNG\r\n--b--");
  });

  it("reads no more of an answer than bodyMax", async () => {
    const res = await pinnedFetch(() => true, { bodyMax: 9 })(`${base}/hook`, { method: "POST", body: "{}" });
    expect(await res.text()).toBe('{"status"');
  });

  it("returns a refusal's status and body", async () => {
    const res = await anywhere(`${base}/gone`, { method: "POST", body: "{}" });
    expect(res.status).toBe(410);
    expect(await res.text()).toBe("hook deleted");
  });

  it("doesn't follow a redirect", async () => {
    const res = await anywhere(`${base}/moved`, { method: "POST", body: "{}" });
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("http://169.254.169.254/");
  });

  it("answers a 204 with no body", async () => {
    const res = await anywhere(`${base}/empty`, { method: "POST", body: "{}" });
    expect(res.status).toBe(204);
    expect(res.body).toBeNull();
  });

  it("gives up with the signal's reason, as fetch does", async () => {
    const err = await anywhere(`${base}/slow`, { method: "POST", body: "{}", signal: AbortSignal.timeout(100) }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(DOMException);
    expect((err as DOMException).name).toBe("TimeoutError");
  });
});

describe("webhookTransport", () => {
  const settings = { encryptionKey: "k" };

  it("resolves names and pins each connection unless told otherwise, on Node", () => {
    const transport = webhookTransport(settings);
    expect(transport.resolveHost).toBe(dnsResolver);
    expect(transport.fetch).toEqual(expect.any(Function));
    expect(transport.fetch).not.toBe(globalThis.fetch);
  });

  it("uses the fetch it is given", () => {
    const given = (async () => new Response()) as unknown as typeof fetch;
    expect(webhookTransport({ ...settings, fetch: given }).fetch).toBe(given);
  });

  it("leaves the runtime's fetch where private addresses are allowed", () => {
    expect(webhookTransport({ ...settings, allowPrivateUrls: true }).fetch).toBeUndefined();
  });
});
