import { verifyGitlabToken } from "@tellfix/integrations";
import { describe, expect, it } from "vitest";

import {
  checkGitlabServer,
  GITLAB_NOT_PUBLIC,
  gitlabHookSecret,
  parseGitlabServer,
  type GitlabSettings,
} from "./gitlab.ts";

const settings: GitlabSettings = { encryptionKey: "k".repeat(32), resolveHost: async () => ["203.0.113.10"] };

describe("a Team's own GitLab server", () => {
  it("is held to the webhook outbound guard: https, and public", async () => {
    for (const url of [
      "http://gitlab.acme.com",
      "https://localhost",
      "https://gitlab.localhost",
      "https://127.0.0.1",
      "https://10.0.0.8",
      "https://172.16.4.2",
      "https://192.168.1.20",
      "https://169.254.169.254",
      "https://[::1]",
      "https://[fe80::1]",
      "https://[fd00::5]",
      "https://[::ffff:127.0.0.1]",
      "https://gitlab.internal",
      "https://metadata.google.internal",
      "https://gitlab.local",
      "https://gitlab",
    ]) {
      expect((await checkGitlabServer(settings, url)).ok, url).toBe(false);
    }
    expect(await checkGitlabServer(settings, "https://gitlab.acme.com/some/page")).toEqual({
      ok: true,
      url: "https://gitlab.acme.com",
    });
  });

  it("is refused when its name resolves to a private address", async () => {
    const internal = { ...settings, resolveHost: async () => ["203.0.113.10", "10.1.2.3"] };
    expect(await checkGitlabServer(internal, "https://gitlab.acme.com")).toEqual({
      ok: false,
      error: GITLAB_NOT_PUBLIC,
    });
  });

  it("may be private only where the deployment allows it", async () => {
    const own = { ...settings, allowPrivateUrls: true };
    expect((await checkGitlabServer(own, "http://gitlab.lan")).ok).toBe(true);
  });

  it("is read from what someone typed, without a user or password in it", () => {
    expect(parseGitlabServer("gitlab.acme.com")).toBe("https://gitlab.acme.com");
    expect(parseGitlabServer(" https://gitlab.acme.com/group/project ")).toBe("https://gitlab.acme.com");
    expect(parseGitlabServer("https://user:pass@gitlab.acme.com")).toBeNull();
    expect(parseGitlabServer("ftp://gitlab.acme.com")).toBeNull();
    expect(parseGitlabServer("")).toBeNull();
  });
});

describe("a project hook's secret token", () => {
  it("is one per connection and project, and only it is accepted", async () => {
    const secret = await gitlabHookSecret(settings, "conn-1", 7);
    expect(secret).toBe(await gitlabHookSecret(settings, "conn-1", 7));
    expect(secret).not.toBe(await gitlabHookSecret(settings, "conn-1", 8));
    expect(secret).not.toBe(await gitlabHookSecret(settings, "conn-2", 7));
    expect(await verifyGitlabToken(secret, secret)).toBe(true);
    expect(await verifyGitlabToken(await gitlabHookSecret(settings, "conn-1", 8), secret)).toBe(false);
    // A prefix, a longer token and an empty one: compared as equal-length digests.
    expect(await verifyGitlabToken(secret.slice(0, 10), secret)).toBe(false);
    expect(await verifyGitlabToken(`${secret}x`, secret)).toBe(false);
    expect(await verifyGitlabToken("", secret)).toBe(false);
  });
});
