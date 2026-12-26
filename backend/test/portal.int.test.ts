import type { Feature, Project, PublicPortal, PublicVoteResult } from "@tellfix/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { app } from "../src/app.ts";
import { getStore } from "../src/store/index.ts";
import { addMember, authCookie, makeIssue, makeProject, makeUser, subscribeUser } from "./helpers.ts";

afterEach(() => vi.useRealTimers());

const as = (cookie: string) => (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { cookie, "content-type": "application/json" },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });

const newSlug = () => `acme-${crypto.randomUUID().slice(0, 8)}`;

/** A project whose portal is on, with one published feature. */
async function livePortal(ownerId: string) {
  const project = await makeProject(ownerId);
  const slug = newSlug();
  await getStore().projects.update(project.id, { portalEnabled: true, portalSlug: slug });
  const feature = await getStore().features.create({
    projectId: project.id,
    title: "Dark mode",
    description: null,
    isPublic: true,
  });
  const read = () => app.request(`/api/portal/${slug}/features`);
  const vote = (voterId = crypto.randomUUID()) =>
    app.request(`/api/portal/${slug}/features/${feature.id}/vote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ voterId }),
    });
  return { project, slug, feature, read, vote };
}

describe("public portal", () => {
  it("is off until an admin gives it a slug and turns it on, and shows only what is published", async () => {
    const owner = await makeUser();
    const project = await makeProject(owner.id);
    const call = as(await authCookie(owner.id));
    const slug = newSlug();
    const path = `/api/projects/${project.id}`;
    const portal = () => app.request(`/api/portal/${slug}/features`);

    const unset = await call("PATCH", path, { portalEnabled: true });
    expect(unset.status).toBe(400);
    expect(await unset.json()).toMatchObject({ code: "portal_slug_required" });

    expect((await call("PATCH", path, { portalSlug: slug })).status).toBe(200);
    expect((await portal()).status).toBe(404);
    const on = await call("PATCH", path, { portalEnabled: true });
    expect((await on.json()) as Project).toMatchObject({ portalEnabled: true, portalSlug: slug });

    const made = await call("POST", `${path}/features`, { title: "Dark mode" });
    const feature = (await made.json()) as Feature;
    expect(feature.isPublic).toBe(false);
    expect(((await (await portal()).json()) as PublicPortal).features).toEqual([]);
    await call("PATCH", `/api/features/${feature.id}`, { isPublic: true });
    expect(((await (await portal()).json()) as PublicPortal).features.map((f) => f.id)).toEqual([feature.id]);
    await call("PATCH", `/api/features/${feature.id}`, { isPublic: false });
    expect(((await (await portal()).json()) as PublicPortal).features).toEqual([]);

    // the slug can't be cleared from under a live portal
    expect((await call("PATCH", path, { portalSlug: null })).status).toBe(400);
    await call("PATCH", path, { portalEnabled: false });
    expect((await portal()).status).toBe(404);

    const member = await makeUser();
    await addMember(project.teamId, member.id);
    expect((await as(await authCookie(member.id))("PATCH", path, { portalEnabled: true })).status).toBe(403);
  });

  it("refuses a slug that is taken or badly formed, saying which", async () => {
    const owner = await makeUser();
    const call = as(await authCookie(owner.id));
    const { slug } = await livePortal(owner.id);
    const other = await makeProject(owner.id);
    const set = (portalSlug: string) => call("PATCH", `/api/projects/${other.id}`, { portalSlug });

    const taken = await set(slug.toUpperCase());
    expect(taken.status).toBe(409);
    expect(await taken.json()).toMatchObject({ code: "portal_slug_taken" });
    for (const bad of ["a", "a".repeat(51), "-acme", "acme-", "acme corp"]) {
      const res = await set(bad);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        code: "portal_slug_invalid",
        error: expect.stringContaining("2 to 50") as string,
      });
    }
    for (const good of [crypto.randomUUID().slice(0, 2), "a".repeat(42) + crypto.randomUUID().slice(0, 8)]) {
      expect((await set(good)).status).toBe(200);
    }
  });

  it("lets only admins and owners change whether a feature is public", async () => {
    const owner = await makeUser();
    const { project, feature, read } = await livePortal(owner.id);
    const path = `/api/projects/${project.id}/features`;
    const [member, admin] = await Promise.all([makeUser(), makeUser()]);
    await addMember(project.teamId, member.id);
    await addMember(project.teamId, admin.id, "admin");
    const asMember = as(await authCookie(member.id));
    const asAdmin = as(await authCookie(admin.id));
    const shown = async () => ((await (await read()).json()) as PublicPortal).features.map((f) => f.title);

    const refused = [
      await asMember("POST", path, { title: "Sneaky", isPublic: true }),
      await asMember("PATCH", `/api/features/${feature.id}`, { isPublic: false }),
      // with an edit they may make, which must not go through either
      await asMember("PATCH", `/api/features/${feature.id}`, { title: "Sneaky", isPublic: true }),
    ];
    for (const res of refused) {
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "Only team admins can change whether a feature is public" });
    }
    expect(await shown()).toEqual(["Dark mode"]);
    expect(await getStore().features.listForProject(project.id)).toHaveLength(1);

    const made = await asMember("POST", path, { title: "Private idea", isPublic: false });
    expect(made.status).toBe(201);
    const idea = (await made.json()) as Feature;
    expect((await asMember("PATCH", `/api/features/${idea.id}`, { isPublic: true })).status).toBe(403);
    const edit = { title: "Night mode", description: "Easier on the eyes", status: "planned" };
    const edited = await asMember("PATCH", `/api/features/${feature.id}`, edit);
    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({ ...edit, isPublic: true });
    expect(await shown()).toEqual(["Night mode"]);

    expect((await asAdmin("PATCH", `/api/features/${idea.id}`, { isPublic: true })).status).toBe(200);
    expect((await asAdmin("POST", path, { title: "From an admin", isPublic: true })).status).toBe(201);
    expect((await shown()).sort()).toEqual(["From an admin", "Night mode", "Private idea"]);
  });

  it("publishes none of a private feature's words when a member merges or attaches", async () => {
    const owner = await makeUser();
    const { project, feature, read } = await livePortal(owner.id);
    const member = await makeUser();
    await addMember(project.teamId, member.id);
    const call = as(await authCookie(member.id));
    const secret = { projectId: project.id, title: "SECRET title", description: "SECRET description" };
    const [first, second] = [await getStore().features.create(secret), await getStore().features.create(secret)];
    const request = await makeIssue(project.id, { kind: "feature", text: "SECRET request" });

    expect((await call("PUT", `/api/issues/${request.id}/feature`, { featureId: feature.id })).status).toBe(200);
    expect((await call("POST", `/api/features/${first.id}/merge`, { into: feature.id })).status).toBe(200);
    const portal = await (await read()).text();
    expect(portal).not.toContain("SECRET");
    expect((JSON.parse(portal) as PublicPortal).features).toMatchObject([
      { id: feature.id, title: "Dark mode", requestCount: 1 },
    ]);

    // the other way round, the private feature stays private
    const merged = await call("POST", `/api/features/${feature.id}/merge`, { into: second.id });
    expect(await merged.json()).toMatchObject({ id: second.id, isPublic: false });
    expect(((await (await read()).json()) as PublicPortal).features).toEqual([]);
  });

  it("is white-label on the plan that includes it, and Tellfix's on the others", async () => {
    for (const [plan, whiteLabel] of [
      ["starter", false],
      ["team", false],
      ["agency", true],
    ] as const) {
      const owner = await makeUser(undefined, { subscribed: false });
      await subscribeUser(owner.id, "active", { plan });
      const { read } = await livePortal(owner.id);
      expect(await (await read()).json(), plan).toMatchObject({ whiteLabel });
    }
  });

  it("closes while the Team's plan has lapsed", async () => {
    const owner = await makeUser(undefined, { subscribed: false });
    const { read, vote } = await livePortal(owner.id);
    expect([(await read()).status, (await vote()).status]).toEqual([404, 404]);
    await subscribeUser(owner.id);
    expect([(await read()).status, (await vote()).status]).toEqual([200, 200]);
  });

  it("counts only the requests the Team's plan still shows it", async () => {
    const owner = await makeUser(undefined, { subscribed: false });
    await subscribeUser(owner.id, "active", { plan: "starter" });
    const { project, feature, read, vote } = await livePortal(owner.id);
    const year = 365 * 24 * 60 * 60_000;
    for (const age of [0, 3 * year]) {
      const issue = await makeIssue(project.id, { kind: "feature", createdAt: new Date(Date.now() - age) });
      await getStore().features.attach(issue.id, feature.id);
    }
    const call = as(await authCookie(owner.id));
    const [team] = (await (await call("GET", `/api/projects/${project.id}/features`)).json()) as Feature[];
    expect(team?.requestCount).toBe(1);
    expect(((await (await read()).json()) as PublicPortal).features[0]).toMatchObject({ requestCount: 1 });
    expect((await (await vote()).json()) as PublicVoteResult).toMatchObject({ requestCount: 1, demandCount: 2 });
  });

  it("enforces admin-only toggles and deletion while letting team members reply to public feature comments", async () => {
    const owner = await makeUser("owner@acme.test", { name: "Alex Admin" });
    const member = await makeUser("member@acme.test", { name: "Jordan Member" });
    const { project, feature, slug } = await livePortal(owner.id);
    await addMember(project.teamId, member.id, "member");
    const guestReq = (method: string, path: string, body?: unknown) =>
      app.request(path, {
        method,
        headers: { "content-type": "application/json" },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });

    const asOwner = as(await authCookie(owner.id));
    const asMember = as(await authCookie(member.id));

    // Non-admin cannot toggle portalAllowSubmissions or portalAllowComments
    expect((await asMember("PATCH", `/api/projects/${project.id}`, { portalAllowSubmissions: true })).status).toBe(403);
    expect((await asMember("PATCH", `/api/projects/${project.id}`, { portalAllowComments: true })).status).toBe(403);

    // Admin enables both
    const enabled = await asOwner("PATCH", `/api/projects/${project.id}`, {
      portalAllowSubmissions: true,
      portalAllowComments: true,
    });
    expect(enabled.status).toBe(200);
    expect(await enabled.json()).toMatchObject({
      portalAllowSubmissions: true,
      portalAllowComments: true,
    });

    // Guest submits an idea -> lands in private unattached feature triage queue
    const submitRes = await guestReq("POST", `/api/portal/${slug}/submissions`, {
      title: "Linear status sync",
      description: "Mirror status changes automatically.",
      guestName: "Maya",
      guestEmail: "maya@customer.test",
    });
    expect(submitRes.status).toBe(201);
    expect(await submitRes.json()).toEqual({ submitted: true });

    const waitingRes = await asMember("GET", `/api/projects/${project.id}/issues?kind=feature&unattached=true`);
    expect(waitingRes.status).toBe(200);
    const waiting = (await waitingRes.json()) as Array<{ text?: string; metadata?: { identity?: { email?: string } } }>;
    expect(waiting.some((i) => i.text?.includes("Linear status sync"))).toBe(true);

    // Guest posts a comment on the public feature
    const guestCommentRes = await guestReq("POST", `/api/portal/${slug}/features/${feature.id}/comments`, {
      guestName: "Maya",
      guestEmail: "maya@customer.test",
      body: "Does this support multiple workspaces?",
    });
    expect(guestCommentRes.status).toBe(201);
    const guestComment = (await guestCommentRes.json()) as { id: string };

    // Team member reads and replies (with teammate email mention stripped)
    const teamListRes = await asMember("GET", `/api/features/${feature.id}/comments`);
    expect(teamListRes.status).toBe(200);
    expect(((await teamListRes.json()) as Array<{ id: string }>).map((c) => c.id)).toEqual([guestComment.id]);

    const replyRes = await asMember("POST", `/api/features/${feature.id}/comments`, {
      parentCommentId: guestComment.id,
      body: "Yes! CC @owner@acme.test for the rollout timeline.",
    });
    expect(replyRes.status).toBe(201);
    const teamReply = (await replyRes.json()) as { id: string; authorKind: string; authorName: string; body: string };
    expect(teamReply.authorKind).toBe("team");
    expect(teamReply.authorName).toBe("Jordan Member");
    expect(teamReply.body).not.toContain("owner@acme.test");

    // Public comments endpoint shows both with no email leakage
    const publicListRes = await guestReq("GET", `/api/portal/${slug}/features/${feature.id}/comments`);
    expect(publicListRes.status).toBe(200);
    const publicListText = await publicListRes.text();
    expect(publicListText).toContain("Jordan Member");
    expect(publicListText).not.toContain("maya@customer.test");
    expect(publicListText).not.toContain("owner@acme.test");
    expect(publicListText).not.toContain("member@acme.test");

    // Non-admin member cannot delete a public comment
    expect((await asMember("DELETE", `/api/features/${feature.id}/comments/${guestComment.id}`)).status).toBe(403);

    // Admin deletes the comment (cascades reply)
    expect((await asOwner("DELETE", `/api/features/${feature.id}/comments/${guestComment.id}`)).status).toBe(200);
    const afterDelete = await guestReq("GET", `/api/portal/${slug}/features/${feature.id}/comments`);
    expect(await afterDelete.json()).toEqual([]);
  });
});
