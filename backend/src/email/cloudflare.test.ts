import { describe, expect, it } from "vitest";

import { CloudflareEmailer, parseAddress, type SendEmailBinding, workersEmailer } from "./cloudflare.ts";

function fakeBinding(result: Promise<{ messageId: string }> = Promise.resolve({ messageId: "msg_1" })) {
  const sent: Parameters<SendEmailBinding["send"]>[0][] = [];
  const binding: SendEmailBinding = {
    send(message) {
      sent.push(message);
      return result;
    },
  };
  return { binding, sent };
}

const message = { to: "ada@example.com", subject: "Hi", html: "<p>Hi</p>", text: "Hi" };

describe("parseAddress", () => {
  it("splits a display name from the address", () => {
    expect(parseAddress("Tellfix <hello@tellfix.app>")).toEqual({ name: "Tellfix", email: "hello@tellfix.app" });
    expect(parseAddress('"Tellfix Team" <hello@tellfix.app>')).toEqual({
      name: "Tellfix Team",
      email: "hello@tellfix.app",
    });
  });

  it("passes a bare address through", () => {
    expect(parseAddress("hello@tellfix.app")).toBe("hello@tellfix.app");
    expect(parseAddress("<hello@tellfix.app>")).toBe("hello@tellfix.app");
  });

  it("splits around space, a tab or a line break at the edges", () => {
    expect(parseAddress("  Tellfix \t <hello@tellfix.app>\n")).toEqual({ name: "Tellfix", email: "hello@tellfix.app" });
    expect(parseAddress("Tellfix\n<hello@tellfix.app>")).toEqual({ name: "Tellfix", email: "hello@tellfix.app" });
  });

  it("passes through what is not one name and one address", () => {
    expect(parseAddress(" Tell\nfix <hello@tellfix.app> ")).toBe("Tell\nfix <hello@tellfix.app>");
    expect(parseAddress("Tellfix <hello @tellfix.app>")).toBe("Tellfix <hello @tellfix.app>");
    expect(parseAddress("Tellfix <a<b@tellfix.app>")).toEqual({ name: "Tellfix <a", email: "b@tellfix.app" });
    expect(parseAddress("Tellfix <hello@tellfix.app> x")).toBe("Tellfix <hello@tellfix.app> x");
    expect(parseAddress("Tellfix <>")).toBe("Tellfix <>");
  });
});

describe("CloudflareEmailer", () => {
  it("sends through the binding and returns its message id", async () => {
    const { binding, sent } = fakeBinding();
    const emailer = new CloudflareEmailer(binding, { from: "Tellfix <hello@tellfix.app>" });

    await expect(emailer.send({ ...message, replyTo: "support@tellfix.app" })).resolves.toEqual({ id: "msg_1" });
    expect(sent).toEqual([
      {
        from: { name: "Tellfix", email: "hello@tellfix.app" },
        to: "ada@example.com",
        subject: "Hi",
        html: "<p>Hi</p>",
        text: "Hi",
        replyTo: "support@tellfix.app",
      },
    ]);
  });

  it("leaves replyTo out when there is none", async () => {
    const { binding, sent } = fakeBinding();
    await new CloudflareEmailer(binding, { from: "hello@tellfix.app" }).send(message);
    expect(sent[0]).not.toHaveProperty("replyTo");
  });

  it("throws when the binding refuses the send", async () => {
    const refused = Object.assign(new Error("recipient suppressed"), { code: "E_RECIPIENT_SUPPRESSED" });
    const { binding } = fakeBinding(Promise.reject(refused));
    await expect(new CloudflareEmailer(binding, { from: "hello@tellfix.app" }).send(message)).rejects.toThrow(
      "recipient suppressed",
    );
  });
});

describe("workersEmailer", () => {
  it("is Cloudflare's only for EMAIL_DRIVER=cloudflare", async () => {
    const { binding, sent } = fakeBinding();
    expect(workersEmailer("console", binding, "hello@tellfix.app")).toBeUndefined();
    expect(workersEmailer("resend", binding, "hello@tellfix.app")).toBeUndefined();

    const emailer = workersEmailer("cloudflare", binding, "hello@tellfix.app");
    expect(emailer).toBeInstanceOf(CloudflareEmailer);
    await emailer!.send(message);
    expect(sent).toHaveLength(1);
  });

  it("fails each send, not its creation, when the binding is missing", async () => {
    const emailer = workersEmailer("cloudflare", undefined, "hello@tellfix.app");
    await expect(emailer!.send(message)).rejects.toThrow("needs the EMAIL send_email binding");
  });
});
