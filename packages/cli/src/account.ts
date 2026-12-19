/** Who `/api/me` says a token is. The session part is Auth.js's and not
 *  typed anywhere, so it is read field by field. */
export interface Account {
  email?: string;
  name?: string;
  /** How the request proved itself: "token" from here. */
  via?: string;
  /** The optional parts this server has. */
  modules: string[];
}

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null && name in value
    ? (value as Record<string, unknown>)[name]
    : undefined;
}

export function accountFrom(me: unknown): Account {
  const user = field(field(me, "session"), "user");
  const email = field(user, "email");
  const name = field(user, "name");
  const via = field(me, "via");
  const modules = field(me, "modules");
  return {
    ...(typeof email === "string" && { email }),
    ...(typeof name === "string" && name.trim() && { name }),
    ...(typeof via === "string" && { via }),
    modules: Array.isArray(modules) ? modules.filter((m): m is string => typeof m === "string") : [],
  };
}

/** `dana@acme.test (Dana)`, with whatever of it there is. */
export function describe(account: Pick<Account, "email" | "name">): string {
  if (account.email && account.name) return `${account.email} (${account.name})`;
  return account.email ?? account.name ?? "an account with no email";
}
