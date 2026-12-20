import { describe, expect, it, vi } from "vitest";

import { createAuthConfig } from "../src/auth/config.ts";
import { resolveDeps } from "../src/deps.ts";
import type { Emailer } from "../src/email/types.ts";
import { magicLinkEmail } from "../src/email/templates/magic-link.ts";
import { fromEnv } from "../src/from-env.ts";
import { getAuthConfig } from "./harness.ts";

const URL_UNDER_TEST = "https://api.tellfix.app/api/auth/callback/magic-link?token=abc123";

/** The magic-link provider, sending through `emailer` when given. */
function magicLinkProvider(emailer?: Emailer) {
  const deps = resolveDeps({ ...fromEnv(), ...(emailer && { emailer }) });
  const provider = createAuthConfig(deps, deps.auth!)().providers.find(
    (p) => "id" in p && p.id === "magic-link",
  );
  if (!provider || !("sendVerificationRequest" in provider)) {
    throw new Error("magic-link provider is not registered");
  }
  return provider;
}

describe("magic-link provider", () => {
  it("is registered alongside Google", () => {
    const ids = getAuthConfig().providers.map((p) => ("id" in p ? p.id : null));
    expect(ids).toContain("magic-link");
    expect(ids).toContain("google");
  });

  it("is an email-type provider so Auth.js uses verificationTokens", () => {
    const provider = magicLinkProvider();
    expect("type" in provider && provider.type).toBe("email");
  });

  it("expires links in 15 minutes - a leaked mail stops working quickly", () => {
    const provider = magicLinkProvider();
    expect("maxAge" in provider && provider.maxAge).toBe(15 * 60);
  });

  it("sends the link through the configured emailer", async () => {
    const send = vi.fn().mockResolvedValue({ id: "msg_1" });

    const provider = magicLinkProvider({ send });
    await provider.sendVerificationRequest({
      identifier: "founder@acme.com",
      url: URL_UNDER_TEST,
      // The remaining params are unused by our implementation.
    } as Parameters<typeof provider.sendVerificationRequest>[0]);

    expect(send).toHaveBeenCalledOnce();
    const msg = send.mock.calls[0]?.[0] as { to: string; html: string; text: string };
    expect(msg.to).toBe("founder@acme.com");
    expect(msg.html).toContain(URL_UNDER_TEST);
    expect(msg.text).toContain(URL_UNDER_TEST);
  });

  it("sends the reviewers' account nothing: its code is fixed and already known", async () => {
    const send = vi.fn().mockResolvedValue({ id: "msg_1" });

    const provider = magicLinkProvider({ send });
    await provider.sendVerificationRequest({
      identifier: "reviewer@directory.test",
      url: URL_UNDER_TEST,
      token: "042137",
    } as Parameters<typeof provider.sendVerificationRequest>[0]);

    expect(send).not.toHaveBeenCalled();
  });

  it("sends the reviewers' account its code once the fixed one has stopped working", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2099-01-02"));
    const send = vi.fn().mockResolvedValue({ id: "msg_1" });

    const provider = magicLinkProvider({ send });
    await provider.sendVerificationRequest({
      identifier: "reviewer@directory.test",
      url: URL_UNDER_TEST,
      token: "042137",
    } as Parameters<typeof provider.sendVerificationRequest>[0]);
    vi.useRealTimers();

    expect(send).toHaveBeenCalledOnce();
  });

  it("surfaces a send failure instead of silently swallowing it", async () => {
    const send = vi.fn().mockRejectedValue(new Error("resend down"));

    const provider = magicLinkProvider({ send });
    await expect(
      provider.sendVerificationRequest({
        identifier: "founder@acme.com",
        url: URL_UNDER_TEST,
      } as Parameters<typeof provider.sendVerificationRequest>[0]),
    ).rejects.toThrow("resend down");
  });
});

describe("magicLinkEmail", () => {
  it("puts the one-time url in both the html and text parts", () => {
    const mail = magicLinkEmail(URL_UNDER_TEST, 15);
    expect(mail.html).toContain(`href="${URL_UNDER_TEST}"`);
    expect(mail.text).toContain(URL_UNDER_TEST);
  });

  it("escapes the url in the button href, once, and keeps it raw in the text", () => {
    const url = "https://api.test/api/auth/callback/magic-link?callbackUrl=https%3A%2F%2Fapp.test&token=abc&email=a%40b.test";
    const mail = magicLinkEmail(url, 15);
    expect(mail.html).toContain(
      'href="https://api.test/api/auth/callback/magic-link?callbackUrl=https%3A%2F%2Fapp.test&amp;token=abc&amp;email=a%40b.test"',
    );
    expect(mail.html).not.toContain("&amp;amp;");
    expect(mail.text).toContain(url);
  });

  it("states the expiry so the link never looks broken when it lapses", () => {
    const mail = magicLinkEmail(URL_UNDER_TEST, 15);
    expect(mail.html).toContain("15 minutes");
    expect(mail.text).toContain("15 minutes");
  });

  it("tells an unexpecting recipient they can ignore it", () => {
    const mail = magicLinkEmail(URL_UNDER_TEST, 15);
    expect(mail.text.toLowerCase()).toContain("ignore this email");
  });
});
