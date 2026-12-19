/**
 * Validates that a storage key is a clean, relative, forward-slash-delimited
 * path with no traversal segments, backslashes, or null bytes.
 */
export function isValidStorageKey(key: string): boolean {
  if (!key || key.startsWith("/") || key.includes("\\") || key.includes("\0")) {
    return false;
  }
  return key.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}
