import { accountFrom, describe } from "../account.ts";
import { createClient } from "../client.ts";
import type { Command } from "../command.ts";
import { sessionFor } from "../context.ts";
import { json } from "../format.ts";

export const whoami: Command = {
  path: ["whoami"],
  summary: "Show who is logged in, and to which server",
  help: [
    "Asks the server, so it also tells you whether the token still works.",
    "Exits 4 when nobody is logged in or the token was refused.",
  ],
  async run(invocation) {
    const { io } = invocation;
    const session = await sessionFor(invocation);
    const account = accountFrom(await createClient(io, session).get<unknown>("/api/me"));
    if (invocation.json) {
      io.out(
        json({
          url: session.url,
          email: account.email ?? null,
          name: account.name ?? null,
          tokenFrom: session.source === "env" ? "TELLFIX_TOKEN" : "login",
          modules: account.modules,
        }),
      );
      return;
    }
    io.out(`Logged in to ${session.url} as ${describe(account)}`);
    io.out(session.source === "env" ? "Token: from TELLFIX_TOKEN" : "Token: saved by tellfix login");
  },
};
