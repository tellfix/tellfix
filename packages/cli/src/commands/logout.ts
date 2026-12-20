import { send } from "../client.ts";
import type { Command } from "../command.ts";
import { sessionFor } from "../context.ts";
import { removeLogin } from "../credentials.ts";
import { json } from "../format.ts";

export const logout: Command = {
  path: ["logout"],
  summary: "Log this machine out and end its token",
  help: [
    "Ends the token on the server, so a copy of it stops working too, and",
    "forgets it here. A token in TELLFIX_TOKEN is not this machine's login:",
    "revoke that one in the dashboard, under API tokens.",
  ],
  async run(invocation) {
    const { io } = invocation;
    const session = await sessionFor(invocation);
    const saved = await removeLogin(io, session.url);
    if (!saved) {
      io.err(`Not logged in to ${session.url}`);
      if (invocation.json) io.out(json({ url: session.url, loggedOut: false }));
      return;
    }
    // Forgotten here either way; a server that can't be reached leaves the
    // token to run out, or to be revoked from the dashboard.
    const revoked = await send(io, session.url, "/api/oauth/revoke", {
      method: "POST",
      body: JSON.stringify({ token: saved.token }),
    }).then(
      (res) => res.ok,
      () => false,
    );
    io.err(`Logged out of ${session.url}`);
    if (!revoked) {
      io.err(
        "The server could not be told, so the token still works there: revoke it in the dashboard, under API tokens.",
      );
    }
    if (invocation.json) io.out(json({ url: session.url, loggedOut: true, revoked }));
  },
};
