import { text, type Command } from "../command.ts";
import { clientFor } from "../context.ts";
import { CliError, EXIT, usageError } from "../errors.ts";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

export const api: Command = {
  path: ["api"],
  summary: "Make any API request as yourself and print the answer",
  usage: "<path> [--method <method>] [--data <json>]",
  options: {
    method: { type: "string", short: "X" },
    data: { type: "string", short: "d" },
  },
  help: [
    "For what the other commands don't cover yet. The path starts with /api/.",
    "The answer is printed as it came; a refusal still prints, and exits 1",
    "(4 when the token was refused).",
    "",
    "  -X, --method <method>  GET, POST, PUT, PATCH or DELETE",
    "                         (default GET, or POST with --data)",
    "  -d, --data <json>      The request body; `-` reads it from stdin",
  ],
  examples: [
    "tellfix api /api/me",
    "tellfix api /api/projects/<id>/features",
    'tellfix api /api/issues/<id> --method PATCH --data \'{"status":"resolved"}\'',
  ],
  async run(invocation) {
    const { io } = invocation;
    const [path, ...extra] = invocation.args;
    if (!path || extra.length > 0) throw usageError("api takes one path, such as /api/me");
    if (!path.startsWith("/")) throw usageError(`The path starts with a slash: /${path}`);

    const given = text(invocation, "data");
    if (given === "-" && io.stdinIsTTY) {
      throw usageError(
        "--data - reads the request body from stdin, but stdin is a terminal",
        'Pipe JSON in (e.g. `echo \'{"status":"resolved"}\' | tellfix api /api/issues/<id> --data -`) or pass JSON inline with --data.',
      );
    }
    const body = given === "-" ? await io.readStdin() : given;
    if (body !== undefined) {
      try {
        JSON.parse(body);
      } catch {
        throw usageError("--data is not valid JSON");
      }
    }
    const method = (text(invocation, "method") ?? (body === undefined ? "GET" : "POST")).toUpperCase();
    if (!METHODS.includes(method)) throw usageError(`--method takes ${METHODS.join(", ")}; got ${method}`);

    const res = await (await clientFor(invocation)).raw(method, path, body);
    if (res.text) io.out(res.text.trimEnd());
    if (!res.ok) {
      throw new CliError(
        `${method} ${path} answered HTTP ${res.status}`,
        res.status === 401 ? EXIT.auth : EXIT.failure,
      );
    }
  },
};
