import { describe, expect, it } from "vitest";

import {
  bearerToken,
  formatUserCode,
  hashToken,
  newDeviceCode,
  newToken,
  newUserCode,
  parseUserCode,
  TOKEN_PREFIX,
} from "./tokens.ts";

describe("API tokens", () => {
  it("makes a prefixed token of 256 random bits, different every time", () => {
    const token = newToken();
    expect(token).toMatch(/^tfx_[A-Za-z0-9_-]{43}$/);
    expect(token.startsWith(TOKEN_PREFIX)).toBe(true);
    expect(newToken()).not.toBe(token);
    expect(newDeviceCode()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("hashes to the SHA-256 in hex", async () => {
    // The well-known digest of "abc".
    expect(await hashToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("reads the token of a Bearer header, and leaves other schemes alone", () => {
    expect(bearerToken("Bearer tfx_abc")).toBe("tfx_abc");
    expect(bearerToken("bearer   tfx_abc  ")).toBe("tfx_abc");
    // A Bearer header with nothing in it is still a token's request: a 401.
    expect(bearerToken("Bearer")).toBe("");
    expect(bearerToken("Bearer ")).toBe("");
    // Not ours: the session decides.
    expect(bearerToken(undefined)).toBeNull();
    expect(bearerToken("Basic dXNlcjpwYXNz")).toBeNull();
    expect(bearerToken("Bearertfx_abc")).toBeNull();
  });
});

describe("user codes", () => {
  it("are eight consonants", () => {
    for (let i = 0; i < 50; i++) expect(newUserCode()).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{8}$/);
  });

  it("read as two groups of four, and parse back however they were typed", () => {
    expect(formatUserCode("WDJBMJHT")).toBe("WDJB-MJHT");
    expect(parseUserCode("WDJB-MJHT")).toBe("WDJBMJHT");
    expect(parseUserCode(" wdjb mjht ")).toBe("WDJBMJHT");
    expect(parseUserCode(formatUserCode(newUserCode()))).toMatch(/^[A-Z]{8}$/);
  });

  it("refuse what cannot be one", () => {
    expect(parseUserCode("WDJB-MJH")).toBeNull();
    expect(parseUserCode("WDJB-MJHTT")).toBeNull();
    // Vowels are not in the alphabet.
    expect(parseUserCode("AEIO-UAEI")).toBeNull();
    expect(parseUserCode("")).toBeNull();
  });
});
