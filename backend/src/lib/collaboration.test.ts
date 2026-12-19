import { describe, expect, it } from "vitest";

import type { TeamMemberProfile } from "../store/types.ts";
import { resolveMentionedUserIds } from "./collaboration.ts";

function member(userId: string, email: string, name: string | null = null): TeamMemberProfile {
  return { teamId: "t", userId, role: "member", createdAt: new Date(0), email, name, image: null };
}

const bob = member("u_bob", "bob@acme.test", "Bob Stone");
const bo = member("u_bo", "bo@acme.test");
const members = [bob, bo];

describe("resolveMentionedUserIds", () => {
  it("finds a teammate by the email's local part, even at the end of a sentence", () => {
    expect(resolveMentionedUserIds("ping @bob", undefined, members)).toEqual(["u_bob"]);
    expect(resolveMentionedUserIds("thanks @bob.", undefined, members)).toEqual(["u_bob"]);
  });

  it("doesn't take a longer handle for a shorter one", () => {
    expect(resolveMentionedUserIds("@bob look", undefined, members)).toEqual(["u_bob"]);
    expect(resolveMentionedUserIds("@bo.b look", undefined, members)).toEqual([]);
  });

  it("keeps only explicit ids that are teammates", () => {
    expect(resolveMentionedUserIds("hi", ["u_bo", "u_outsider"], members)).toEqual(["u_bo"]);
  });
});
