// The Worker also answers on api.tellfix.app, so the dashboard loads there
// too, but its API calls are cross-origin and refused: a dashboard page opened
// there goes on to the same path on app.tellfix.app.
const MOVED_HOSTS: Readonly<Record<string, string>> = {
  "api.tellfix.app": "https://app.tellfix.app",
};

/** Where to send a dashboard page opened on another host, or null to stay. */
export function movedTo(location: Pick<Location, "hostname" | "pathname" | "search" | "hash">): string | null {
  const origin = MOVED_HOSTS[location.hostname];
  if (!origin) return null;
  // Joined as text, not resolved with new URL(): a path that starts with //
  // would otherwise resolve to another host.
  return `${origin}${location.pathname}${location.search}${location.hash}`;
}
