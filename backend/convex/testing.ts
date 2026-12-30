import type { TableNames } from "./_generated/dataModel";
import { serverMutation, serverQuery, strip } from "./lib/server.ts";

// For the backend's integration suite only (test/harness.ts). Every function
// refuses to run unless the deployment sets TELLFIX_ALLOW_TEST_RESET=true,
// which a production deployment must never do.

function assertTestDeployment(): void {
  if (process.env.TELLFIX_ALLOW_TEST_RESET !== "true") {
    throw new Error("testing functions are disabled on this deployment");
  }
}

const TABLES: TableNames[] = [
  "users",
  "authAccounts",
  "verificationTokens",
  "signInAttempts",
  "teams",
  "teamMembers",
  "teamInvites",
  "teamInviteLinks",
  "projects",
  "issues",
  "issueSearch",
  "issueEvents",
  "projectTags",
  "savedViews",
  "issueTags",
  "issueComments",
  "issueCommentLinks",
  "issueCommentSyncs",
  "commentMentions",
  "ingestKeys",
  "features",
  "featureVotes",
  "featureComments",
  "connections",
  "destinations",
  "deliveries",
  "subscriptions",
  "trials",
  "billingSettings",
  "usageAlerts",
  "usageBuckets",
  "webhookEvents",
  "waitlistSignups",
  "apiTokens",
  "deviceGrants",
  "shopifyShops",
  "reviewLinks",
  "issueShares",
  "rateLimits",
  "files",
];

/** Empties every table and the stored files: a clean slate before each test. */
export const reset = serverMutation({
  args: {},
  handler: async (ctx) => {
    assertTestDeployment();
    for (const file of await ctx.db.query("files").collect()) await ctx.storage.delete(file.storageId);
    for (const table of TABLES) {
      for (const doc of await ctx.db.query(table).collect()) await ctx.db.delete(table, doc._id);
    }
  },
});

// Whole tables the Store has no reason to list, for assertions.

export const connections = serverQuery({
  args: {},
  handler: async (ctx) => {
    assertTestDeployment();
    return (await ctx.db.query("connections").collect()).map(strip);
  },
});

export const destinations = serverQuery({
  args: {},
  handler: async (ctx) => {
    assertTestDeployment();
    return (await ctx.db.query("destinations").collect()).map(strip);
  },
});

export const webhookEvents = serverQuery({
  args: {},
  handler: async (ctx) => {
    assertTestDeployment();
    return (await ctx.db.query("webhookEvents").collect()).map(strip);
  },
});

export const waitlistSignups = serverQuery({
  args: {},
  handler: async (ctx) => {
    assertTestDeployment();
    return (await ctx.db.query("waitlistSignups").collect()).map(strip);
  },
});
