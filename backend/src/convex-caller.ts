import { ConvexHttpClient } from "convex/browser";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";

// The backend's one connection to Convex, shared by the Convex store and the
// Convex storage driver. Every Tellfix function demands the server secret
// (convex/lib/server.ts), so callers pass the other arguments and this adds it.

type WithoutSecret<F extends FunctionReference<"query" | "mutation">> = Omit<FunctionArgs<F>, "secret">;

export interface ConvexCaller {
  query<F extends FunctionReference<"query">>(fn: F, args: WithoutSecret<F>): Promise<FunctionReturnType<F>>;
  mutation<F extends FunctionReference<"mutation">>(fn: F, args: WithoutSecret<F>): Promise<FunctionReturnType<F>>;
}

export function createConvexCaller(url: string, secret: string): ConvexCaller {
  const client = new ConvexHttpClient(url);
  return {
    query: (fn, args) => client.query(fn, withSecret(fn, args, secret)),
    // skipQueue: requests from different users must not wait on each other.
    mutation: (fn, args) =>
      retryConflicts(() => client.mutation(fn, withSecret(fn, args, secret), { skipQueue: true })),
  };
}

/** How many more times a mutation that lost to others is sent. */
const CONFLICT_RETRIES = 8;

/** Runs a mutation again when others kept changing what it read, as reports
 *  created at once in one project do (each rewrites the project's row).
 *  Convex retries a few times itself, then answers with this error; nothing
 *  was written, so sending it again is safe. */
async function retryConflicts<T>(run: () => Promise<T>): Promise<T> {
  for (let retry = 0; ; retry++) {
    try {
      return await run();
    } catch (error) {
      const conflict = error instanceof Error && error.message.includes('"OptimisticConcurrencyControlFailure"');
      if (!conflict || retry === CONFLICT_RETRIES) throw error;
      // A random wait, so those that collided don't collide again.
      await new Promise((done) => setTimeout(done, Math.random() * Math.min(50 * 2 ** retry, 1000)));
    }
  }
}

/** The full arguments: TypeScript cannot see that `Omit<A, "secret">` plus the
 *  secret is `A` again, so this is the one place that says so. */
function withSecret<F extends FunctionReference<"query" | "mutation">>(
  _fn: F,
  args: WithoutSecret<F>,
  secret: string,
): FunctionArgs<F> {
  return { ...args, secret } as FunctionArgs<F>;
}
