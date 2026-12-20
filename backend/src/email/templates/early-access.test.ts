import { describe, expect, it } from "vitest";

import { earlyAccessReservedEmail } from "./early-access.ts";

describe("earlyAccessReservedEmail", () => {
  const email = earlyAccessReservedEmail();

  it("renders a subject with html and text bodies", () => {
    expect(email.subject).toBe("Tellfix product updates");
    expect(email.html).toContain("<html>");
    expect(email.text.trim().length).toBeGreaterThan(0);
  });

  it("is signed by Ganesh, not a team alias", () => {
    expect(email.text).toContain("Ganesh");
    expect(email.html).toContain("Ganesh");
    expect(email.text).not.toContain("The Tellfix team");
    expect(email.html).not.toContain("The Tellfix team");
  });

  it("confirms product updates for a service already in use", () => {
    for (const body of [email.text, email.html]) {
      expect(body).toContain("Tellfix product updates");
      expect(body).toContain("email you when we ship something new");
      expect(body).not.toMatch(/launch|early access/i);
    }
  });

  it("says how to stop the emails, without naming an address", () => {
    // A reply goes to the sender's own reply-to or from address, so a
    // self-hosted backend's list doesn't point its subscribers at ours.
    for (const body of [email.text, email.html]) {
      expect(body).toContain("To stop these emails, reply to this one.");
      expect(body).not.toContain("hello@tellfix.app");
    }
  });

  it("uses no em dashes (house style)", () => {
    for (const body of [email.text, email.html]) {
      expect(body).not.toContain("—"); // — em dash
      expect(body).not.toContain("&mdash;");
    }
  });
});
