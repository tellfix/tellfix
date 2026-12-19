import { getConvex } from "../convex-client.ts";
import { getDb } from "../db/client.ts";
import { env } from "../env.ts";
import { createConvexStore } from "./convex.ts";
import { createPostgresStore } from "./postgres.ts";
import type { FullStore } from "./types.ts";

export type * from "./types.ts";

let instance: FullStore | null = null;

/** The deployment's store (DATABASE_DRIVER), created on first use. Only the
 *  env-built app (`fromEnv()`) and scripts use it; routes read the app's own
 *  store from the request context (`c.get("store")`). */
export function getStore(): FullStore {
  instance ??= createStore();
  return instance;
}

function createStore(): FullStore {
  switch (env.DATABASE_DRIVER) {
    case "postgres":
      return createPostgresStore(getDb());
    case "convex":
      return createConvexStore(getConvex());
    case "custom":
      throw new Error("DATABASE_DRIVER=custom requires passing `store` to createApp()");
  }
}
