import { describe, expect, it } from "vitest";

import type { Deps } from "../deps.ts";
import type { DeliveryRecord, TeamMemberProfile } from "../store/types.ts";
import { deliveriesForIssues, resolveMentionedUserIds, withoutMemberEmails } from "./collaboration.ts";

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

  it("still finds a teammate once their handle was rewritten for a public comment", () => {
    expect(resolveMentionedUserIds(withoutMemberEmails("ping @bob", members), undefined, members)).toEqual(["u_bob"]);
  });

  it("keeps only explicit ids that are teammates", () => {
    expect(resolveMentionedUserIds("hi", ["u_bo", "u_outsider"], members)).toEqual(["u_bo"]);
  });
});

describe("deliveriesForIssues", () => {
  const delivery = (issueId: string) => ({ id: `d_${issueId}`, issueId }) as DeliveryRecord;

  it("reads a long list 100 ids at a time and gives every issue a list", async () => {
    const calls: string[][] = [];
    const store = {
      integrations: {
        listDeliveriesForIssues: async (ids: readonly string[]) => {
          calls.push([...ids]);
          return ids.filter((id) => id === "i0" || id === "i249").map(delivery);
        },
      },
    } as unknown as Deps["store"];
    const ids = Array.from({ length: 250 }, (_, i) => `i${i}`);

    const byIssue = await deliveriesForIssues(store, [...ids, "i0"]);

    expect(calls.map((c) => c.length)).toEqual([100, 100, 50]);
    expect(byIssue?.size).toBe(250);
    expect(byIssue?.get("i0")).toEqual([delivery("i0")]);
    expect(byIssue?.get("i249")).toEqual([delivery("i249")]);
    expect(byIssue?.get("i1")).toEqual([]);
  });

  it("is undefined when the store keeps no deliveries", async () => {
    expect(await deliveriesForIssues({} as Deps["store"], ["i1"])).toBeUndefined();
  });
});

describe("withoutMemberEmails", () => {
  it("names a teammate in place of their email or its local part", () => {
    expect(withoutMemberEmails("cc @bob, and @BOB@acme.test.", members)).toBe("cc @Bob Stone, and @Bob Stone.");
  });

  it("says teammate when there is no name to show, or the name is an email", () => {
    const mail = member("u_kim", "kim.lee@acme.test", "kim.lee@acme.test");
    expect(withoutMemberEmails("@bo and @kim.lee", [...members, mail])).toBe("@teammate and @teammate");
  });

  it("doesn't name one of two teammates who share a local part", () => {
    const other = member("u_bob2", "bob@other.test", "Bob Marsh");
    expect(withoutMemberEmails("@bob or @bob@other.test", [bob, other])).toBe("@teammate or @Bob Marsh");
  });

  it("leaves a name it put in alone, longer handles, and addresses typed out", () => {
    const stone = member("u_stone", "stone@acme.test", "Al");
    const text = "@bobby @bob.b @bob+x help@bob";
    expect(withoutMemberEmails(text, members)).toBe(text);
    expect(withoutMemberEmails("@bob stone", [bob, stone])).toBe("@Bob Stone stone");
  });
});
