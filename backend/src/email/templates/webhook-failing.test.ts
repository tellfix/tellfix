import { describe, expect, it } from "vitest";

import { webhookFailingEmail } from "./webhook-failing.ts";

const base = {
  projectName: "Shop <beta>",
  host: "hooks.zapier.com",
  failures: 3,
  lastError: 'Webhook answered HTTP 500: <html>"down"</html>',
  paused: false,
  settingsUrl: "https://app.tellfix.app/projects/p1/settings",
};

describe("webhookFailingEmail", () => {
  it("names the host, the project, the count, the last error and the settings link", () => {
    const { subject, text, html } = webhookFailingEmail(base);
    expect(subject).toBe("Webhook to hooks.zapier.com is failing: Shop <beta>");
    expect(text).toContain(
      "3 events in a row from Shop <beta> couldn't be delivered to the webhook at hooks.zapier.com",
    );
    expect(text).toContain(base.lastError);
    expect(text).toContain(base.settingsUrl);
    expect(text).toContain("at most once a day");
    expect(html).toContain(`href="${base.settingsUrl}"`);
  });

  it("says when the webhook was paused, and how to resume it", () => {
    const { subject, text } = webhookFailingEmail({ ...base, failures: 20, paused: true });
    expect(subject).toBe("Webhook to hooks.zapier.com paused: deliveries from Shop <beta> kept failing");
    expect(text).toContain("after 20 events in a row couldn't be delivered");
    expect(text).toContain("press Resume");
  });

  it("escapes what people and receivers typed in the html", () => {
    const { html } = webhookFailingEmail(base);
    expect(html).not.toContain("<beta>");
    expect(html).not.toContain('<html>"down"');
    expect(html).toContain("Shop &lt;beta&gt;");
  });

  it("shortens a long error", () => {
    const { text } = webhookFailingEmail({ ...base, lastError: "x".repeat(1000) });
    expect(text).toContain(`${"x".repeat(299)}…`);
    expect(text).not.toContain("x".repeat(300));
  });
});
