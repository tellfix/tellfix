import { describe, expect, it, vi } from "vitest";

import type { Deps } from "../deps.ts";
import type { DeliveryRecord, TeamMemberProfile } from "../store/types.ts";
import {
  deliveriesForIssues,
  loadCollaborationUsers,
  resolveMentionedUserIds,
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

describe("loadCollaborationUsers", () => {
  it("returns an empty map without querying store when no non-empty IDs are given", async () => {
    let called = false;
    const store = {
      teams: {
        members: async () => {
          called = true;
          return [];
        },
      },
      auth: {
        adapter: () => ({
          getUser: async () => {
            called = true;
            return null;
          },
        }),
      },
    } as unknown as Deps["store"];
    expect((await loadCollaborationUsers(store, [null, undefined, ""], ["t1"])).size).toBe(0);
    expect(called).toBe(false);
  });

  it("queries unique teams first and falls back to store.auth for former members", async () => {
    const teamCalls: string[] = [];
    const authCalls: string[] = [];
    const store = {
      teams: {
        members: async (tid: string) => {
          teamCalls.push(tid);
          return tid === "t1"
            ? [{ ...bob, image: "https://img/bob.png" }, member("u_extra", "extra@acme.test", "Ignored")]
            : [bo];
        },
      },
      auth: {
        adapter: () => ({
          getUser: async (id: string) => {
            authCalls.push(id);
            return id === "u_former" ? { id, email: "former@acme.test", name: "Former", image: null } : null;
          },
        }),
      },
    } as unknown as Deps["store"];

    const users = await loadCollaborationUsers(
      store,
      ["u_bob", "u_bo", "u_former", "u_gone", "u_bob"],
      ["t1", "t2", "t1"],
    );
    expect(teamCalls).toEqual(["t1", "t2"]);
    expect(authCalls.sort()).toEqual(["u_former", "u_gone"]);
    expect(users.get("u_bob")).toEqual({
      id: "u_bob",
      email: "bob@acme.test",
      name: "Bob Stone",
      image: "https://img/bob.png",
    });
    expect(users.get("u_bo")).toEqual({ id: "u_bo", email: "bo@acme.test" });
    expect(users.get("u_former")).toEqual({ id: "u_former", email: "former@acme.test", name: "Former" });
    expect(users.has("u_extra")).toBe(false);
    expect(users.has("u_gone")).toBe(false);
  });

  it("bounds fallback getUser concurrency for former members and omits deleted users", async () => {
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

    const result = await loadCollaborationUsers(store, [bob.userId, ...formerIds, "deleted_user", "former_0"], ["t"]);

    expect(getUser).toHaveBeenCalledTimes(26);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(10);
    expect(result.get(bob.userId)).toEqual({ id: bob.userId, email: bob.email, name: bob.name });
    expect(result.get("former_24")).toEqual({
      id: "former_24",
      email: "former_24@acme.test",
      name: "Former former_24",
    });
    expect(result.has("deleted_user")).toBe(false);
  });

  it("handles missing store.teams and missing store.auth gracefully", async () => {
    const authOnly = {
      auth: { adapter: () => ({ getUser: async (id: string) => ({ id, email: "a@acme.test", name: "Auth" }) }) },
    } as unknown as Deps["store"];
    expect((await loadCollaborationUsers(authOnly, ["u_a"], ["t1"])).get("u_a")).toEqual({
      id: "u_a",
      email: "a@acme.test",
      name: "Auth",
    });
    const teamsOnly = { teams: { members: async () => [bob] } } as unknown as Deps["store"];
    const found = await loadCollaborationUsers(teamsOnly, ["u_bob", "u_missing"], ["t1"]);
    expect(found.get("u_bob")?.name).toBe("Bob Stone");
    expect(found.has("u_missing")).toBe(false);
  });
});
