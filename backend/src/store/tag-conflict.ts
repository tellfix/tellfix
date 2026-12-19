/** A project already has a tag with this slug. Every store driver throws
 *  this, so the route answers 409 whichever store is behind it (a Convex
 *  deployment hides a plain Error's message in production). */
export class TagConflictError extends Error {
  constructor(slug: string, options?: { cause?: unknown }) {
    super(`Tag "${slug}" already exists in this project`, options);
    this.name = "TagConflictError";
  }
}

/** Postgres refused a write over a unique index (SQLSTATE 23505), whether the
 *  driver error is thrown as is or wrapped by Drizzle. */
export function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}
