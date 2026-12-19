// What the process exits with. An agent or a script reads this before it
// reads any text, so each number means one thing and none is reused.
export const EXIT = {
  ok: 0,
  /** The command ran and failed: the API refused, the network is down. */
  failure: 1,
  /** The command line itself is wrong; nothing was attempted. */
  usage: 2,
  /** Nobody is logged in, or the token no longer works. `tellfix login` fixes it. */
  auth: 4,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

/** A failure with something to tell the person: its message goes to stderr
 *  and its code to the shell. Anything else thrown is a bug. */
export class CliError extends Error {
  readonly exitCode: ExitCode;
  /** A next step, printed under the message. */
  readonly hint: string | undefined;

  constructor(message: string, exitCode: ExitCode = EXIT.failure, hint?: string) {
    super(message);
    this.name = "CliError";
    this.exitCode = exitCode;
    this.hint = hint;
  }
}

export function usageError(message: string, hint?: string): CliError {
  return new CliError(message, EXIT.usage, hint);
}

export function authError(message: string, hint?: string): CliError {
  return new CliError(message, EXIT.auth, hint);
}
