import { TRIAGE_TABS, type TriageTabKey } from "./triage";

/**
 * The reports a report was opened from, in the order the list showed them, so
 * the report screen can step to the one before or after it and, once triaged,
 * on to the next. It rides along in the router's location state: a report
 * opened from a link or a bookmark has none, and the screen shows no stepping.
 */
export interface QueueItem {
  id: string;
  projectId: string;
}

export interface Queue {
  items: QueueItem[];
  /** The list it came from, for when the queue runs out. */
  back: string;
  /** The list's triage tab, to go back to it and to know what a change keeps in it. */
  tab?: TriageTabKey;
}

const isTab = (x: unknown): x is TriageTabKey => TRIAGE_TABS.some((t) => t.key === x);

/** The tab a list was on, handed back to it in location state. */
export function readTab(state: unknown): TriageTabKey | null {
  if (typeof state !== "object" || state === null || !("tab" in state)) return null;
  const tab = (state as { tab: unknown }).tab;
  return isTab(tab) ? tab : null;
}

/** The report a list was left for, handed back so the list can return to its row. */
export function readFrom(state: unknown): string | null {
  if (typeof state !== "object" || state === null || !("from" in state)) return null;
  const from = (state as { from: unknown }).from;
  return typeof from === "string" ? from : null;
}

/**
 * The row J (down) or K (up) moves to, from row `current` (-1 for none) in a
 * list of `count`; null when there is nowhere to go. With no row yet, either
 * key starts at the top.
 */
export function stepIndex(current: number, count: number, key: "j" | "k"): number | null {
  if (count === 0) return null;
  if (current < 0) return 0;
  const to = key === "j" ? current + 1 : current - 1;
  return to >= 0 && to < count ? to : null;
}

export const issuePath = (item: QueueItem) => `/projects/${item.projectId}/issues/${item.id}`;

const isItem = (x: unknown): x is QueueItem =>
  typeof x === "object" &&
  x !== null &&
  typeof (x as QueueItem).id === "string" &&
  typeof (x as QueueItem).projectId === "string";

/** The queue in a location's state, if that state holds a well-formed one. */
export function readQueue(state: unknown): Queue | null {
  if (typeof state !== "object" || state === null || !("queue" in state)) return null;
  const queue = (state as { queue: unknown }).queue;
  if (typeof queue !== "object" || queue === null) return null;
  const { items, back, tab } = queue as { items: unknown; back: unknown; tab: unknown };
  if (!Array.isArray(items) || !items.every(isItem) || typeof back !== "string") return null;
  return isTab(tab) ? { items, back, tab } : { items, back };
}

/** Where `id` sits in the queue and what is either side of it; null if it isn't in it. */
export function position(
  queue: Queue,
  id: string,
): { index: number; total: number; prev?: QueueItem; next?: QueueItem } | null {
  const index = queue.items.findIndex((i) => i.id === id);
  if (index === -1) return null;
  return {
    index,
    total: queue.items.length,
    prev: queue.items[index - 1],
    next: queue.items[index + 1],
  };
}

/**
 * Where to go once `id` is triaged. Out of the list it came from: the report
 * that took its place (the next one, or the one before when it was last), in a
 * queue without it, or nothing when it was the only one left. Still in it (the
 * All tab, say): the next one, in the same queue, or nothing at the end.
 */
export function afterTriage(
  queue: Queue,
  id: string,
  stays = false,
): { item: QueueItem; queue: Queue } | null {
  const at = position(queue, id);
  if (!at) return null;
  if (stays) return at.next ? { item: at.next, queue } : null;
  const rest = { ...queue, items: queue.items.filter((i) => i.id !== id) };
  const item = at.next ?? at.prev;
  return item ? { item, queue: rest } : null;
}
