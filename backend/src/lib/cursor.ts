import type { IssueCursor } from "../store/types.ts";

/** Where the next page starts: after the last issue of this one. */
export function writeCursor({ createdAt, id, priorityRank: rank }: IssueCursor): string {
  const base = `${createdAt.getTime().toString(36)}.${id}`;
  return rank !== undefined ? `p${rank}:${base}` : base;
}

export function readCursor(s: string): IssueCursor | null {
  const priorityMatch = /^p([0-4]):([0-9a-z]+)\.(.+)$/.exec(s);
  if (priorityMatch) {
    const [, rankStr, msStr, id] = priorityMatch;
    if (!rankStr || !msStr || !id) return null;
    const createdAt = new Date(Number.parseInt(msStr, 36));
    return Number.isNaN(createdAt.getTime()) ? null : { createdAt, id, priorityRank: Number(rankStr) };
  }
  const dot = s.indexOf(".");
  const ms = Number.parseInt(s.slice(0, dot), 36);
  const id = s.slice(dot + 1);
  if (dot < 1 || !/^[0-9a-z]+$/.test(s.slice(0, dot)) || !id) return null;
  const createdAt = new Date(ms);
  return Number.isNaN(createdAt.getTime()) ? null : { createdAt, id };
}
