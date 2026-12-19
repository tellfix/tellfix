import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { verifySlackSignature } from "./webhook.ts";

const secret = "8f742231b10e8888abcd99yyyzzz85a5";
const body = JSON.stringify({ type: "event_callback", event: { type: "app_uninstalled" }, team_id: "T1" });
const at = 1_733_030_000;
const now = () => at * 1000;
const sign = (s: string, timestamp: number | string, b: string) =>
  `v0=${createHmac("sha256", s).update(`v0:${timestamp}:${b}`).digest("hex")}`;
const headers = (signature: string | null | undefined, timestamp: string | null | undefined = String(at)) => ({
  signature,
  timestamp,
});

describe("verifySlackSignature", () => {
  it("accepts a signature Slack would send", async () => {
    expect(await verifySlackSignature(body, headers(sign(secret, at, body)), secret, now)).toBe(true);
  });

  it("matches the example in Slack's own docs", async () => {
    // docs.slack.dev/authentication/verifying-requests-from-slack
    const docsBody =
      "token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c";
    const ok = await verifySlackSignature(
      docsBody,
      { signature: "v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503", timestamp: "1531420618" },
      secret,
      () => 1_531_420_618_000,
    );
    expect(ok).toBe(true);
  });

  it("allows five minutes of clock difference either way, and no more", async () => {
    const signed = (timestamp: number) =>
      verifySlackSignature(body, headers(sign(secret, timestamp, body), String(timestamp)), secret, now);
    expect(await signed(at - 300)).toBe(true);
    expect(await signed(at + 300)).toBe(true);
    // A captured request, replayed later.
    expect(await signed(at - 301)).toBe(false);
    expect(await signed(at + 301)).toBe(false);
  });

  it("rejects a wrong secret, a tampered body and a timestamp the signature wasn't made for", async () => {
    expect(await verifySlackSignature(body, headers(sign("other", at, body)), secret, now)).toBe(false);
    expect(await verifySlackSignature(`${body} `, headers(sign(secret, at, body)), secret, now)).toBe(false);
    expect(await verifySlackSignature(body, headers(sign(secret, at, body), String(at + 1)), secret, now)).toBe(false);
  });

  it("rejects missing or malformed headers", async () => {
    const good = sign(secret, at, body);
    expect(await verifySlackSignature(body, headers(null), secret, now)).toBe(false);
    expect(await verifySlackSignature(body, headers(undefined), secret, now)).toBe(false);
    expect(await verifySlackSignature(body, headers("v1=abc"), secret, now)).toBe(false);
    expect(await verifySlackSignature(body, headers("v0=nothex"), secret, now)).toBe(false);
    expect(await verifySlackSignature(body, headers(good, null), secret, now)).toBe(false);
    expect(await verifySlackSignature(body, headers(good, "soon"), secret, now)).toBe(false);
    expect(await verifySlackSignature(body, headers(good, ""), secret, now)).toBe(false);
  });

  it("rejects everything when the secret is empty", async () => {
    expect(await verifySlackSignature(body, headers(sign("", at, body)), "", now)).toBe(false);
  });
});
