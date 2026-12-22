import { describe, expect, it } from "vitest";

import { EXIT } from "./errors.ts";
import { COMMANDS, run } from "./run.ts";
import { fakeIo, loggedIn, ME } from "./test/fake-io.ts";

describe("run", () => {
  it("prints help to stdout and exits 0 for no arguments, --help and help", async () => {
    for (const argv of [[], ["--help"], ["-h"], ["help"]]) {
      const io = fakeIo();
      expect(await run(argv, io)).toBe(EXIT.ok);
      expect(io.stdout.join("\n")).toContain("Usage: tellfix <command> [flags]");
      expect(io.stderr).toEqual([]);
      expect(io.calls).toEqual([]);
    }
  });

  it("lists every command in the help, and documents the exit codes and environment", async () => {
    const io = fakeIo();
    await run(["--help"], io);
    const help = io.stdout.join("\n");
    for (const command of COMMANDS) expect(help).toContain(`  ${command.path.join(" ")}`);
    for (const word of ["TELLFIX_TOKEN", "TELLFIX_URL", "TELLFIX_PROJECT", "Exit codes:", "--json"]) {
      expect(help).toContain(word);
    }
  });

  it("prints the version", async () => {
    for (const argv of [["--version"], ["-v"], ["version"]]) {
      const io = fakeIo();
      expect(await run(argv, io)).toBe(EXIT.ok);
      expect(io.stdout).toEqual(["9.9.9"]);
    }
  });

  it("shows a command's own help, by --help or by help <command>, without running it", async () => {
    for (const argv of [
      ["issue", "list", "--help"],
      ["help", "issue", "list"],
      ["issue", "list", "-h", "--status", "new"],
    ]) {
      const io = fakeIo();
      expect(await run(argv, io)).toBe(EXIT.ok);
      const help = io.stdout.join("\n");
      expect(help).toContain("Usage: tellfix issue list");
      expect(help).toContain("--status");
      expect(help).toContain("Examples:");
      expect(io.calls).toEqual([]);
    }
  });

  it("lists a group's commands for issue --help", async () => {
    const io = fakeIo();
    expect(await run(["issue", "--help"], io)).toBe(EXIT.ok);
    expect(io.stdout.join("\n")).toContain("issue view");
  });

  it("exits 2 and attempts nothing for a command line it cannot read", async () => {
    const cases: [string[], string][] = [
      [["frob"], "Unknown command: frob"],
      [["issue"], "issue needs a command"],
      [["issue", "--json"], "issue needs a command"],
      [["issue", "frob"], "Unknown command: issue frob"],
      [["--json", "issue", "frob"], "Unknown command: issue frob"],
      [["whoami", "--frob"], "Unknown option '--frob'"],
      [["issue", "list", "--status"], "--status"],
      [["--url"], "--url"],
      [["--unknown", "whoami"], "Unknown option '--unknown'"],
      [["--json"], "Missing command"],
      [["--", "whoami"], "Unknown command: --"],
      [["issue", "--project", "Acme", "list"], "Place command flags like --project after the issue subcommand"],
    ];
    for (const [argv, message] of cases) {
      const io = fakeIo();
      expect(await run(argv, io)).toBe(EXIT.usage);
      expect(io.stderr.join("\n")).toContain(message);
      expect(io.stdout).toEqual([]);
      expect(io.calls).toEqual([]);
    }
  });

  it("shows valid subcommands when a command flag is placed between a group and subcommand", async () => {
    const io = fakeIo();
    expect(await run(["issue", "--project", "Acme", "list"], io)).toBe(EXIT.usage);
    expect(io.stderr.join("\n")).toContain("after the issue subcommand");
    expect(io.stderr.at(-1)).toContain("One of: issue list");
  });

  it("accepts global flags before a command or between a group and subcommand", async () => {
    const whoamiJson = loggedIn(fakeIo(() => ({ status: 200, body: ME })));
    expect(await run(["--json", "whoami"], whoamiJson)).toBe(EXIT.ok);
    expect(JSON.parse(whoamiJson.stdout.join("\n"))).toMatchObject({ email: "dana@acme.test" });

    const urlSpace = loggedIn(
      fakeIo((call) =>
        call.path === "/api/projects" ? { status: 200, body: [] } : { status: 404, body: { error: "Not found" } },
      ),
      "https://tellfix.example.com",
    );
    expect(await run(["--url", "https://tellfix.example.com", "project", "list", "--json"], urlSpace)).toBe(EXIT.ok);
    expect(urlSpace.calls[0]?.url).toBe("https://tellfix.example.com/api/projects");
    expect(urlSpace.stdout).toEqual(["[]"]);

    const urlEquals = loggedIn(
      fakeIo(() => ({ status: 200, body: ME })),
      "https://tellfix.example.com",
    );
    expect(await run(["--url=https://tellfix.example.com", "whoami"], urlEquals)).toBe(EXIT.ok);
    expect(urlEquals.calls[0]?.url).toBe("https://tellfix.example.com/api/me");

    const midPath = loggedIn(
      fakeIo((call) => {
        if (call.path === "/api/projects")
          return {
            status: 200,
            body: [
              {
                id: "p1",
                name: "Acme",
                team: { id: "t1", name: "Acme", role: "owner" },
                key: "pk",
                allowedOrigins: [],
                allowedApps: [],
                aiKey: false,
                emailCapture: "off",
                nameCapture: false,
                sendReceiptEmail: false,
                sendResolutionEmail: false,
                replyToEmail: null,
                showFixedNotice: false,
                resolutionMessage: null,
                teamAlertEmails: [],
                createdAt: "2026-11-01T09:00:00.000Z",
                issueCount: 0,
              },
            ],
          };
        if (call.path === "/api/projects/p1/issues") return { status: 200, body: [] };
        return { status: 404, body: { error: "Not found" } };
      }),
    );
    expect(await run(["issue", "--json", "list"], midPath)).toBe(EXIT.ok);
    expect(midPath.stdout).toEqual(["[]"]);
  });

  it("preserves help and version behavior when combined with global flags", async () => {
    for (const argv of [
      ["--json", "--help"],
      ["--url", "https://tellfix.example.com", "-h"],
      ["--json", "help"],
    ]) {
      const io = fakeIo();
      expect(await run(argv, io)).toBe(EXIT.ok);
      expect(io.stdout.join("\n")).toContain("Usage: tellfix <command> [flags]");
      expect(io.calls).toEqual([]);
    }

    for (const argv of [
      ["--help", "issue", "list"],
      ["issue", "--help", "list"],
      ["--json", "help", "issue", "list"],
    ]) {
      const io = fakeIo();
      expect(await run(argv, io)).toBe(EXIT.ok);
      expect(io.stdout.join("\n")).toContain("Usage: tellfix issue list");
      expect(io.calls).toEqual([]);
    }

    for (const argv of [
      ["--help", "issue"],
      ["--json", "issue", "--help"],
      ["help", "issue"],
    ]) {
      const io = fakeIo();
      expect(await run(argv, io)).toBe(EXIT.ok);
      expect(io.stdout.join("\n")).toContain("Usage: tellfix issue <command> [flags]");
      expect(io.calls).toEqual([]);
    }

    for (const argv of [
      ["--json", "--version"],
      ["--url", "https://tellfix.example.com", "-v"],
      ["--json", "version"],
    ]) {
      const io = fakeIo();
      expect(await run(argv, io)).toBe(EXIT.ok);
      expect(io.stdout).toEqual(["9.9.9"]);
      expect(io.calls).toEqual([]);
    }
  });

  it("shows the root help for --help first, whatever follows, unless that is a command", async () => {
    for (const rest of [["frob"], ["--frob"], ["--url"], ["--version"]]) {
      const io = fakeIo();
      expect(await run(["--help", ...rest], io)).toBe(EXIT.ok);
      expect(io.stdout.join("\n")).toContain("Usage: tellfix <command> [flags]");
    }
  });

  it("shows help, and runs nothing, for help <command> --", async () => {
    const io = fakeIo();
    expect(await run(["help", "whoami", "--"], io)).toBe(EXIT.ok);
    expect(io.stdout.join("\n")).toContain("Usage: tellfix whoami");
    expect(io.calls).toEqual([]);
  });

  it("says what is wrong with a misplaced or half-typed flag", async () => {
    for (const [argv, message] of [
      [["--url", "issue", "list"], '--url needs a value, but the command "issue" comes next'],
      [["--url", "whoami"], '--url needs a value, but the command "whoami" comes next'],
      [["issue", "--frob"], "Unknown option '--frob'"],
      [["issue", "--project", "Acme", "list"], "Place command flags like --project after the issue subcommand"],
      [["--project", "Acme", "issue", "list"], "Place command flags like --project after the command"],
      [["--json=true", "whoami"], "does not take an argument"],
    ] as const) {
      const io = fakeIo();
      expect(await run([...argv], io)).toBe(EXIT.usage);
      expect(io.stderr[0]).toContain(message);
      expect(io.calls).toEqual([]);
    }
  });

  it("points at the command's help when a flag is wrong", async () => {
    const io = fakeIo();
    await run(["issue", "list", "--frob"], io);
    expect(io.stderr.at(-1)).toBe("Run `tellfix issue list --help` for its flags.");
  });

  it("turns an unexpected failure into exit 1 and a request to report it", async () => {
    const io = fakeIo();
    io.files.read = async () => {
      throw new TypeError("disk on fire");
    };
    expect(await run(["whoami"], io)).toBe(EXIT.failure);
    expect(io.stderr.join("\n")).toContain("disk on fire");
    expect(io.stderr.at(-1)).toContain("This is a bug in the Tellfix CLI");
  });
});
