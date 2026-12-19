import { describe, expect, it } from "vitest";
import type { TeamMember } from "@tellfix/shared";

import { extractMentionIds, memberHandle, memberInitials, memberLabel } from "../lib/use-team-members";

const members: TeamMember[] = [
  { userId: "u1", name: "Ada Lovelace", email: "ada@example.com", image: null, role: "owner", joinedAt: "2026-01-01T00:00:00Z" },
  { userId: "u2", name: "Grace Hopper", email: "grace@example.com", image: null, role: "member", joinedAt: "2026-01-01T00:00:00Z" },
  { userId: "u3", name: null, email: "alex.kim@example.com", image: null, role: "admin", joinedAt: "2026-01-01T00:00:00Z" },
];

describe("IssueActivity mention helpers", () => {
  it("extracts mentioned teammate userIds from @handles", () => {
    expect(extractMentionIds("Hey @grace-hopper and @alex-kim can you look?", members)).toEqual(["u2", "u3"]);
    expect(extractMentionIds("Email user@grace-hopper.com is not a mention", members)).toEqual([]);
    expect(extractMentionIds("Duplicate @ada-lovelace and @ada-lovelace", members)).toEqual(["u1"]);
  });

  it("derives readable labels, handles, and initials", () => {
    expect(memberLabel(members[0]!)).toBe("Ada Lovelace");
    expect(memberLabel(members[2]!)).toBe("alex.kim@example.com");
    expect(memberInitials(members[0]!)).toBe("AL");
    expect(memberInitials(members[2]!)).toBe("AK");
    expect(memberHandle(members[0]!)).toBe("ada-lovelace");
    expect(memberHandle(members[2]!)).toBe("alex-kim");
  });
});
