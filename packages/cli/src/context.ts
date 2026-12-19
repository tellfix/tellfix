import { createClient, type Client } from "./client.ts";
import { text, type Invocation } from "./command.ts";
import { resolveSession, type Session } from "./credentials.ts";

/** Where this run talks to and as whom: `--url`, the environment, the saved login. */
export function sessionFor(invocation: Invocation): Promise<Session> {
  const url = text(invocation, "url");
  return resolveSession(invocation.io, { ...(url !== undefined && { url }) });
}

/** The API as whoever is logged in; an auth error when nobody is. */
export async function clientFor(invocation: Invocation): Promise<Client> {
  return createClient(invocation.io, await sessionFor(invocation));
}
