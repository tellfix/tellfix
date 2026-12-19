/** Any value a page logs, as text for a report: an error's stack, JSON for
 *  data, and never a throw. */
export function stringify(v: unknown): string {
  if (typeof v === "string") return v;
  if (v instanceof Error) return v.stack ?? v.message;
  try {
    // `JSON.stringify` returns undefined for undefined, functions and symbols.
    return JSON.stringify(v) ?? String(v);
  } catch {
    // Circular, or a BigInt inside; `String` can throw too, on an object with
    // no prototype (no `toString`), so the last resort is the tag.
    try {
      return String(v);
    } catch {
      return Object.prototype.toString.call(v);
    }
  }
}
