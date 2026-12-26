import { describe, expect, it, vi } from "vitest";

import type { Deps } from "../deps.ts";
import type { DeliveryRecord, TeamMemberProfile } from "../store/types.ts";
import {
  deliveriesForIssues,
  resolveMentionedUserIds,
  resolveTeamUsers,
  withoutMemberEmails,
} from "./collaboration.ts";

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

describe("resolveTeamUsers", () => {
  it("returns an empty map immediately with zero store calls when no non-null user IDs exist", async () => {
    const membersFn = vi.fn(async () => []);
    const getUser = vi.fn(async () => null);
    const store = {
      teams: { members: membersFn },
      auth: { adapter: () => ({ getUser }) },
    } as unknown as Deps["store"];

    const result = await resolveTeamUsers(store, ["t1"], [null, undefined, ""]);

    expect(result.size).toBe(0);
    expect(membersFn).not.toHaveBeenCalled();
    expect(getUser).not.toHaveBeenCalled();
  });

  it("deduplicates teams and user IDs, fetches teams once in parallel, and skips getUser for current members", async () => {
    const teamMembers: Record<string, TeamMemberProfile[]> = {
      t1: [
        {
          teamId: "t1",
          userId: "u1",
          role: "owner",
          createdAt: new Date(0),
          email: "u1@acme.test",
          name: "Alice",
          image: "https://img/1",
        },
      ],
      t2: [
        {
          teamId: "t2",
          userId: "u2",
          role: "member",
          createdAt: new Date(0),
          email: "u2@acme.test",
          name: null,
          image: null,
        },
      ],
    };
    const membersFn = vi.fn(async (tid: string) => teamMembers[tid] ?? []);
    const getUser = vi.fn(async () => null);
    const store = {
      teams: { members: membersFn },
      auth: { adapter: () => ({ getUser }) },
    } as unknown as Deps["store"];

    const result = await resolveTeamUsers(store, ["t1", "t2", "t1"], ["u1", "u2", "u1", null]);

    expect(membersFn).toHaveBeenCalledTimes(2);
    expect(getUser).not.toHaveBeenCalled();
    expect(result.get("u1")).toEqual({ id: "u1", email: "u1@acme.test", name: "Alice", image: "https://img/1" });
    expect(result.get("u2")).toEqual({ id: "u2", email: "u2@acme.test", name: null, image: null });
  });

  it("falls back to bounded-concurrency getUser lookups for former members and omits deleted users", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const formerIds = Array.from({ length: 25 }, (_, i) => `former_${i}`);
    const getUser = vi.fn(async (id: string) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 2));
      inFlight--;
      if (id === "deleted_user") return null;
      return { id, email: `${id}@acme.test`, emailVerified: null, name: `Former ${id}`, image: null };
    });
    const store = {
      teams: { members: vi.fn(async () => [bob]) },
      auth: { adapter: () => ({ getUser }) },
    } as unknown as Deps["store"];

    const result = await resolveTeamUsers(store, ["t"], [bob.userId, ...formerIds, "deleted_user", "former_0"]);

    expect(getUser).toHaveBeenCalledTimes(26);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(10);
    expect(result.get(bob.userId)).toEqual({ id: bob.userId, email: bob.email, name: bob.name, image: null });
    expect(result.get("former_24")).toEqual({
      id: "former_24",
      email: "former_24@acme.test",
      name: "Former former_24",
      image: null,
    });
    expect(result.has("deleted_user")).toBe(false);
  });

  it("skips team lookup and resolves unique users via bounded getUser when store.teams is undefined", async () => {
    const getUser = vi.fn(async (id: string) => ({
      id,
      email: `${id}@acme.test`,
      emailVerified: null,
      name: `User ${id}`,
      image: null,
    }));
    const store = {
      auth: { adapter: () => ({ getUser }) },
    } as unknown as Deps["store"];

    const result = await resolveTeamUsers(store, ["t1"], ["u1", "u2", "u1"]);

    expect(getUser).toHaveBeenCalledTimes(2);
    expect(result.get("u1")?.name).toBe("User u1");
    expect(result.get("u2")?.name).toBe("User u2");
  });
});
