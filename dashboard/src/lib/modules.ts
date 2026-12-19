import type { BackendModule } from "@tellfix/shared";
import { createContext, useContext } from "react";

/** Every optional part a backend can have: what one from before `/api/me`
 *  listed its modules has. */
export const ALL_MODULES: readonly BackendModule[] = ["teams", "triage", "features", "integrations", "billing"];

// Parts that came after `/api/me` began listing them: a backend that doesn't
// say can't have these, so they are known but not assumed.
const LATER_MODULES: readonly BackendModule[] = ["tokens", "reviewLinks"];

/** Every part this dashboard knows, those that came later included. */
export const EVERY_MODULE: readonly BackendModule[] = [...ALL_MODULES, ...LATER_MODULES];

const KNOWN = new Set<string>(EVERY_MODULE);

/** What `/api/me` says this backend has. A backend that doesn't say has them
 *  all; names this dashboard doesn't know are ignored. */
export function modulesFrom(me: unknown): ReadonlySet<BackendModule> {
  if (typeof me !== "object" || me === null || !("modules" in me) || !Array.isArray(me.modules)) {
    return new Set(ALL_MODULES);
  }
  return new Set(me.modules.filter((m): m is BackendModule => typeof m === "string" && KNOWN.has(m)));
}

export const ModulesContext = createContext<ReadonlySet<BackendModule>>(new Set(ALL_MODULES));

/** The optional parts of the backend this dashboard talks to: show a feature
 *  only when `has(module)`. */
export function useModules(): { has: (module: BackendModule) => boolean } {
  const modules = useContext(ModulesContext);
  return { has: (module) => modules.has(module) };
}

export interface MeState {
  userId: string | null;
}

export const MeContext = createContext<MeState>({ userId: null });

/** The signed-in user's account id, populated once `/api/me` resolves. */
export function useMe(): MeState {
  return useContext(MeContext);
}
