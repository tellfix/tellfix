/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as auth from "../auth.js";
import type * as billing from "../billing.js";
import type * as collaboration from "../collaboration.js";
import type * as features from "../features.js";
import type * as files from "../files.js";
import type * as integrations from "../integrations.js";
import type * as issues from "../issues.js";
import type * as lib_issueIndex from "../lib/issueIndex.js";
import type * as lib_server from "../lib/server.js";
import type * as lib_usageBuckets from "../lib/usageBuckets.js";
import type * as migrations from "../migrations.js";
import type * as projects from "../projects.js";
import type * as rateLimits from "../rateLimits.js";
import type * as shopify from "../shopify.js";
import type * as reviewLinks from "../reviewLinks.js";
import type * as shares from "../shares.js";
import type * as signIn from "../signIn.js";
import type * as teams from "../teams.js";
import type * as testing from "../testing.js";
import type * as tokens from "../tokens.js";
import type * as validators from "../validators.js";
import type * as waitlist from "../waitlist.js";
import type * as webhooks from "../webhooks.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  auth: typeof auth;
  billing: typeof billing;
  collaboration: typeof collaboration;
  features: typeof features;
  files: typeof files;
  integrations: typeof integrations;
  issues: typeof issues;
  "lib/issueIndex": typeof lib_issueIndex;
  "lib/server": typeof lib_server;
  "lib/usageBuckets": typeof lib_usageBuckets;
  migrations: typeof migrations;
  projects: typeof projects;
  rateLimits: typeof rateLimits;
  shopify: typeof shopify;
  reviewLinks: typeof reviewLinks;
  shares: typeof shares;
  signIn: typeof signIn;
  teams: typeof teams;
  testing: typeof testing;
  tokens: typeof tokens;
  validators: typeof validators;
  waitlist: typeof waitlist;
  webhooks: typeof webhooks;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
