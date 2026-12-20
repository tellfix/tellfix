import { describe, expect, it } from "vitest";
import type { TeamMember } from "@tellfix/shared";

import { mentionHandle, mentionsInBody } from "./mentions";

function member(userId: string, email: string, name: string | null = null): TeamMember {
  return { userId, email, name, image: null, role: "member", joinedAt: "2026-01-01T00:00:00.000Z" };
}

const alice = member("u_alice", "alice@acme.test", "Alice Smith");
const al = member("u_al", "al@acme.test");
const members = [alice, al];

describe("mentionHandle", () => {
  it("is the email's local part", () => {
    expect(mentionHandle(alice)).toBe("alice");
  });
});

describe("mentionsInBody", () => {
  it("keeps a picked teammate whose handle is still in the body", () => {
    expect(mentionsInBody("@alice can you look?", ["u_alice"], members)).toEqual(["u_alice"]);
    expect(mentionsInBody("thanks @ALICE.", ["u_alice"], members)).toEqual(["u_alice"]);
  });

  it("drops one picked and then deleted from the draft", () => {
    expect(mentionsInBody("can someone look?", ["u_alice"], members)).toEqual([]);
  });

  it("doesn't take a longer handle for a shorter one", () => {
    expect(mentionsInBody("@alice look", ["u_al", "u_alice"], members)).toEqual(["u_alice"]);
  });

  it("drops an id that is no longer a teammate", () => {
    expect(mentionsInBody("@gone", ["u_gone"], members)).toEqual([]);
  });
});
