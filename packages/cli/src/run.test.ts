import { describe, expect, it } from "vitest";

import { EXIT } from "./errors.ts";
import { COMMANDS, run } from "./run.ts";
import { fakeIo } from "./test/fake-io.ts";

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
      [["issue", "frob"], "Unknown command: issue frob"],
      [["whoami", "--frob"], "Unknown option '--frob'"],
      [["issue", "list", "--status"], "--status"],
      [["--json", "whoami"], "Unknown command"],
    ];
    for (const [argv, message] of cases) {
      const io = fakeIo();
      expect(await run(argv, io)).toBe(EXIT.usage);
      expect(io.stderr.join("\n")).toContain(message);
      expect(io.stdout).toEqual([]);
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
