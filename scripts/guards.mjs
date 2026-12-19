// Steps that can't be taken back refuse to run unless asked for by name.
// `node scripts/guards.mjs release`, `node scripts/guards.mjs deploy` and
// `node scripts/guards.mjs migrate` exit non-zero with the reason; the package
// scripts run them first.
import { pathToFileURL } from "node:url";

/** @typedef {Record<string, string | undefined>} Env */

/** Why `pnpm release` must not publish now, or null when it may.
 *  @param {Env} env
 *  @returns {string | null} */
export function releaseRefusal(env) {
  return env.TELLFIX_RELEASE === "publish"
    ? null
    : "CI publishes to npm when a version bump reaches main (docs/releasing.md). To publish by hand, as a fix while Actions is down: TELLFIX_RELEASE=publish pnpm release";
}

/** Why a deploy must not run now, or null when it may. CI deploys on a push
 *  to main; by hand only when asked for, as a fix while Actions is down.
 *  @param {Env} env
 *  @returns {string | null} */
export function deployRefusal(env) {
  if (env.CI === "true" && env.GITHUB_REF === "refs/heads/main") return null;
  if (env.TELLFIX_DEPLOY === "by-hand") return null;
  return "Merging to main deploys. To deploy by hand (Actions is down), use a clean checkout of origin/main and set TELLFIX_DEPLOY=by-hand.";
}

/** Why migrating the production database must not run now, or null when it
 *  may: as for a deploy, and only against a DATABASE_URL named outright. The
 *  migration config would otherwise fall back to backend/.env, which points at
 *  a local database (or, worse, at the wrong one).
 *  @param {Env} env
 *  @returns {string | null} */
export function migrateRefusal(env) {
  const refusal = deployRefusal(env);
  if (refusal) return refusal;
  if (!env.DATABASE_URL) {
    return "DATABASE_URL is not set. In CI it is the `production` environment's DATABASE_URL secret: the database's direct (unpooled) connection string.";
  }
  return null;
}

const GUARDS = { release: releaseRefusal, deploy: deployRefusal, migrate: migrateRefusal };

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const which = process.argv[2];
  const guard = GUARDS[/** @type {keyof typeof GUARDS} */ (which)];
  const refusal = guard ? guard(process.env) : `unknown guard: ${which}`;
  if (refusal) {
    console.error(refusal);
    process.exit(1);
  }
}
