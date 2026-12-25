import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ResendEmailer } from "./resend.ts";

const message = { to: "dana@example.com", subject: "Hi", html: "<p>Hi</p>", text: "Hi" };

const sent = () => Response.json({ id: "email-1" });
const refused = (name: string, headers: Record<string, string> = {}) =>
  Response.json({ statusCode: 429, name, message: `refused: ${name}` }, { status: 429, headers });

describe("ResendEmailer", () => {
  const fetchMock = vi.fn<typeof fetch>();
  const emailer = new ResendEmailer({ apiKey: "re_test", from: "Tellfix <hello@example.com>" });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it("waits as long as Resend asks and sends again when over the per-second limit", async () => {
    fetchMock
      .mockResolvedValueOnce(refused("rate_limit_exceeded", { "retry-after": "2" }))
      .mockResolvedValueOnce(sent());
    const result = emailer.send(message);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual({ id: "email-1" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("caps a long wait and gives up after three retries", async () => {
    fetchMock.mockImplementation(async () => refused("rate_limit_exceeded", { "retry-after": "3600" }));
    const result = expect(emailer.send(message)).rejects.toThrow("Resend send failed: refused: rate_limit_exceeded");
    await vi.advanceTimersByTimeAsync(6_000);
    await result;
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("does not retry a used-up quota", async () => {
    fetchMock.mockImplementation(async () => refused("daily_quota_exceeded"));
    await expect(emailer.send(message)).rejects.toThrow("daily_quota_exceeded");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
