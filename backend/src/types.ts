import type { AuthVia, TeamRole } from "@tellfix/shared";

import type { TeamBenefits } from "./lib/billing.ts";
import type { Deps } from "./deps.ts";
import type { Store, TeamRecord } from "./store/types.ts";

/** Per-request memoization for team listing and billing access checks.
 *  Created fresh on every HTTP request (never shared across requests) so role
 *  revocations and subscription webhooks take effect immediately. */
export interface RequestAccessCache {
  teamsByUser: Map<string, Promise<Array<TeamRecord & { role: TeamRole }>>>;
  teamAccess: Map<string, TeamBenefits | null>;
}

// `authUser` is added to Hono's context by @hono/auth-js's own module
// augmentation, so it isn't declared here.
export interface AppEnv {
  Variables: {
    /** The app's store, `deps.store`: the core plus whichever modules it has.
     *  A route mounted for a module gets it with `requireModule`. */
    store: Store;
    /** What the app was built from (createApp). */
    deps: Deps;
    /** How the request past the /api gate proved who it is: the dashboard's
     *  session, or an API token (middleware/apiAuth.ts). */
    authVia: AuthVia;
    /** Request-scoped memoization for team membership list and billing access. */
    accessCache?: RequestAccessCache;
  };
}
