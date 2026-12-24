import type { DeviceAuthorization } from "@tellfix/shared";

import { accountFrom, describe, type Account } from "../account.ts";
import { createClient } from "../client.ts";
import { text, type Command } from "../command.ts";
import { sessionFor } from "../context.ts";
import { saveLogin } from "../credentials.ts";
import { DeviceFlowError, startDeviceLogin, waitForDeviceToken, type DeviceFlowFailure } from "../device-flow.ts";
import { CliError, usageError } from "../errors.ts";
import { json } from "../format.ts";
import type { Io } from "../io.ts";

// `tellfix login`: the OAuth 2.0 device flow (RFC 8628), in device-flow.ts,
// which the VS Code extension runs too. This file words its failures for a
// terminal and saves the token.

/** The hint under each way a login can fail, where there is one to give. */
const HINTS: Partial<Record<DeviceFlowFailure, string>> = {
  unsupported: "It is not a Tellfix server, or it is one from before the CLI or built without API tokens.",
  rate_limited: "Wait a minute and try again.",
  expired: "Run `tellfix login` again.",
};

/** The device flow as the CLI runs it: through its `Io`, failing with a `CliError`. */
async function deviceLogin(
  io: Io,
  url: string,
  clientName: string,
  shown: (login: DeviceAuthorization) => void,
): Promise<string> {
  const deps = {
    fetch: (input: string, init?: RequestInit) => io.fetch(input, init),
    sleep: (ms: number) => io.sleep(ms),
    now: () => io.now(),
    userAgent: `tellfix-cli/${io.version}`,
  };
  try {
    const started = await startDeviceLogin(deps, url, clientName);
    shown(started);
    return await waitForDeviceToken(deps, url, started);
  } catch (error) {
    if (error instanceof DeviceFlowError) throw new CliError(error.message, undefined, HINTS[error.reason]);
    throw error;
  }
}

async function whoIs(io: Io, url: string, token: string): Promise<Account> {
  return accountFrom(await createClient(io, { url, token, source: "file" }).get<unknown>("/api/me"));
}

export const login: Command = {
  path: ["login"],
  summary: "Log this machine in, through your browser",
  usage: "[--no-browser] [--name <name>] [--with-token]",
  options: {
    "no-browser": { type: "boolean" },
    name: { type: "string" },
    "with-token": { type: "boolean" },
  },
  help: [
    "Prints a link and a short code, and waits while you approve the code in",
    "the Tellfix dashboard. The login lasts until 90 days pass without use.",
    "",
    "  --no-browser   Only print the link; do not try to open it",
    "  --name <name>  What this machine is called under API tokens",
    "                 (default: its hostname)",
    "  --with-token   Read a token from stdin and save it, instead of the",
    "                 browser: for a token made in the dashboard",
    "",
    "In CI or a sandbox, skip login: set TELLFIX_TOKEN to a token from the",
    "dashboard's API tokens page.",
  ],
  examples: [
    "tellfix login",
    "tellfix login --url https://tellfix.example.com",
    "tellfix login --with-token < token.txt",
  ],
  async run(invocation) {
    const { io } = invocation;
    const { url } = await sessionFor(invocation);

    let token: string;
    if (invocation.flags["with-token"]) {
      if (io.stdinIsTTY) {
        throw usageError(
          "--with-token reads the token from stdin, but stdin is a terminal",
          "Pipe the token in (e.g. `echo $TOKEN | tellfix login --with-token`) or run `tellfix login` to log in through your browser.",
        );
      }
      token = (await io.readStdin()).trim();
      if (!token) throw usageError("--with-token reads the token from stdin, and stdin was empty");
    } else {
      const name = text(invocation, "name")?.trim() || io.deviceName || "Tellfix CLI";
      token = await deviceLogin(io, url, name, (started) => {
        io.err("To log in, open this link and check that the page shows the same code:");
        io.err("");
        io.err(`  ${started.verification_uri_complete}`);
        io.err("");
        io.err(`  Code: ${started.user_code}`);
        io.err("");
        if (io.interactive && !invocation.flags["no-browser"]) io.openBrowser(started.verification_uri_complete);
        io.err("Waiting for you to approve it in the browser...");
      });
    }

    // Before it is kept: a token the server refuses is not a login.
    const account = await whoIs(io, url, token);
    await saveLogin(io, url, {
      token,
      ...(account.email !== undefined && { email: account.email }),
      ...(account.name !== undefined && { name: account.name }),
    });
    io.err(`Logged in to ${url} as ${describe(account)}`);
    if (io.env.TELLFIX_TOKEN?.trim()) {
      io.err("Note: TELLFIX_TOKEN is set, and commands use it instead of this login.");
    }
    if (invocation.json) io.out(json({ url, email: account.email ?? null, name: account.name ?? null }));
  },
};
