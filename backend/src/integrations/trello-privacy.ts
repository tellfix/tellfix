import { TRELLO_API_URL } from "@tellfix/integrations";
import { z } from "zod";
import type { Deps } from "../deps.ts";

const events = z.array(z.object({ id: z.string().min(1), event: z.string(), date: z.iso.datetime() }));

/** Trello returns up to 14 days of privacy notices, oldest first. Replaying
 *  that window covers missed runs. Only a deleted account removes the link.
 *  A profile change drops the cached name without disturbing live tokens. */
export async function pollTrelloPrivacy(deps: Deps): Promise<void> {
  const privacy = deps.integrations.trello?.privacy;
  const store = deps.store.integrations;
  if (!privacy || !store) return;

  // Keep this app secret on Trello's API origin, even with a custom TRELLO_URL.
  if (!/^[a-f0-9]{24}$/i.test(privacy.pluginId)) throw new Error("Invalid Trello Power-Up ID");
  const url = new URL(`/1/plugins/${privacy.pluginId}/compliance/memberPrivacy`, TRELLO_API_URL);
  url.searchParams.set("secret", privacy.secret);
  url.searchParams.set("limit", "1000");
  const deleted = new Set<string>();
  const updated = new Set<string>();
  for (;;) {
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`Trello privacy check returned ${res.status}`);
    const page = events.parse(await res.json());
    for (const { id, event } of page) {
      if (event === "accountDeleted") deleted.add(id);
      if (event === "accountUpdated") updated.add(id);
    }
    if (page.length < 1000) break;
    const last = page.at(-1)?.date;
    if (!last || last === url.searchParams.get("since")) throw new Error("Trello privacy cursor stalled");
    url.searchParams.set("since", last);
    // The privacy endpoint accepts only six requests per minute.
    await new Promise((resolve) => setTimeout(resolve, 10_100));
  }
  if (deleted.size === 0 && updated.size === 0) return;
  for (const conn of await store.listConnectionsByProvider("trello")) {
    if (deleted.has(conn.externalId)) await store.deleteConnection(conn.id);
    else if (updated.has(conn.externalId) && conn.label !== "Trello member") {
      await store.setConnectionLabel(conn.id, "Trello member");
    }
  }
}
