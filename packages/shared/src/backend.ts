import type { AuthVia } from "./tokens.ts";

/** The optional parts of a Tellfix backend. One built from parts may leave
 *  any of them out, and the dashboard then hides what needs it. */
export type BackendModule =
  | "teams"
  | "triage"
  | "features"
  | "integrations"
  | "billing"
  | "tokens"
  | "reviewLinks"
  | "collaboration"
  | "shares";

/** GET /api/me: the signed-in Account (Auth.js's session fields, not typed
 *  here) and what this backend offers. A backend from before `modules` has
 *  every one of them. */
export interface Me {
  modules: BackendModule[];
  /** How this request signed in. Absent from a backend older than API tokens,
   *  where it was always the session. */
  via?: AuthVia;
}
