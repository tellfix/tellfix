import type {
  AsanaDestinationConfig,
  IntercomDestinationConfig,
  ZendeskDestinationConfig,
  AzureDevopsDestinationConfig,
  CapturedMetadata,
  ClickupDestinationConfig,
  CommentSyncErrorCode,
  CommentSyncStatus,
  ConnectionAuth,
  ConnectionStatus,
  FeatureStatus,
  GithubDestinationConfig,
  GitlabDestinationConfig,
  Importance,
  IntegrationProvider,
  IssueCloseReason,
  IssueEvent,
  IssueKind,
  IssuePriority,
  IssueStatus,
  LinearDestinationConfig,
  TeamworkDestinationConfig,
  WrikeDestinationConfig,
  BasecampDestinationConfig,
  MondayDestinationConfig,
  NotionDestinationConfig,
  ShortcutDestinationConfig,
  JiraDestinationConfig,
  Region,
  SlackDestinationConfig,
  TranscriptStatus,
  TrelloDestinationConfig,
  WebhookDestinationConfig,
  WebhookEventType,
} from "@tellfix/shared";
import { metadataSchema, regionSchema } from "@tellfix/server";
import type { GenericValidator, Infer } from "convex/values";
import { getTableColumns, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import type { z } from "zod";

import schema from "../../convex/schema.ts";
import {
  asanaConfig,
  intercomConfig,
  zendeskConfig,
  azureDevopsConfig,
  capturedMetadata,
  clickupConfig,
  commentSyncErrorCode,
  commentSyncStatus,
  connectionAuth,
  connectionStatus,
  featureStatus,
  githubConfig,
  gitlabConfig,
  importance,
  issueCloseReason,
  issueEventKind,
  issueKind,
  issuePriority,
  notionConfig,
  mondayConfig,
  basecampConfig,
  wrikeConfig,
  teamworkConfig,
  issueStatus,
  linearConfig,
  shortcutConfig,
  jiraConfig,
  provider,
  region,
  slackConfig,
  transcriptStatus,
  trelloConfig,
  webhookConfig,
  webhookEventType,
} from "../../convex/validators.ts";
import * as pg from "./schema/index.ts";

// The three stores keep the same data: Postgres (src/db/schema), Convex
// (convex/schema.ts and convex/validators.ts) and, for the core, memory. A
// field added to one and not the others is a report the Convex store refuses
// or silently loses. These checks need no database and no deployment; the
// shared conformance suite (src/testing/store-conformance.ts, run against
// every store, Convex included through convex-test in
// src/store/convex.test.ts) then round-trips a report with every field set.

// --- the wire format (zod, what ingest accepts) against Convex ---

/** A validator or zod schema reduced to what both can say: the type, which
 *  fields an object has and whether each is optional, and enum values. */
type Shape =
  | { type: "string" | "number" | "boolean" | "null" | "any" }
  | { type: "enum"; values: string[] }
  | { type: "array"; of: Shape }
  | { type: "record"; key: Shape; value: Shape }
  | { type: "object"; fields: Record<string, { shape: Shape; optional: boolean }> }
  | { type: "union"; of: Shape[] };

function fromConvex(validator: GenericValidator): Shape {
  const val = validator as GenericValidator & {
    fields?: Record<string, GenericValidator>;
    members?: GenericValidator[];
    element?: GenericValidator;
    key?: GenericValidator;
    value?: unknown;
  };
  switch (val.kind) {
    case "string":
      return { type: "string" };
    case "float64":
    case "int64":
      return { type: "number" };
    case "boolean":
      return { type: "boolean" };
    case "null":
      return { type: "null" };
    case "any":
      return { type: "any" };
    case "literal":
      return { type: "enum", values: [String(val.value)] };
    case "array":
      return { type: "array", of: fromConvex(val.element!) };
    case "record":
      return { type: "record", key: fromConvex(val.key!), value: fromConvex(val.value as GenericValidator) };
    case "object":
      return {
        type: "object",
        fields: Object.fromEntries(
          Object.entries(val.fields!).map(([name, field]) => [
            name,
            { shape: fromConvex(field), optional: field.isOptional === "optional" },
          ]),
        ),
      };
    case "union": {
      const members = val.members!.map(fromConvex);
      // a union of literals is an enum
      if (members.every((m) => m.type === "enum")) {
        return { type: "enum", values: members.flatMap((m) => (m.type === "enum" ? m.values : [])).sort() };
      }
      return { type: "union", of: members };
    }
    default:
      throw new Error(`no Shape for a Convex ${val.kind}`);
  }
}

interface ZodDef {
  type: string;
  shape?: Record<string, z.ZodType>;
  innerType?: z.ZodType;
  element?: z.ZodType;
  keyType?: z.ZodType;
  valueType?: z.ZodType;
  entries?: Record<string, string>;
  options?: z.ZodType[];
  in?: z.ZodType;
  out?: z.ZodType;
}

function zodDef(schema: z.ZodType): ZodDef {
  return (schema as unknown as { _zod: { def: ZodDef } })._zod.def;
}

function fromZod(schema: z.ZodType): Shape {
  const def = zodDef(schema);
  switch (def.type) {
    case "string":
      return { type: "string" };
    case "number":
      return { type: "number" };
    case "boolean":
      return { type: "boolean" };
    case "null":
      return { type: "null" };
    case "enum":
      return { type: "enum", values: Object.values(def.entries!).sort() };
    case "array":
      return { type: "array", of: fromZod(def.element!) };
    case "record":
      return { type: "record", key: fromZod(def.keyType!), value: fromZod(def.valueType!) };
    case "object":
      return {
        type: "object",
        fields: Object.fromEntries(
          Object.entries(def.shape!).map(([name, field]) => {
            const optional = zodDef(field).type === "optional";
            return [name, { shape: fromZod(optional ? zodDef(field).innerType! : field), optional }];
          }),
        ),
      };
    case "union":
      return { type: "union", of: def.options!.map(fromZod) };
    // A value cut to fit (`z.string().transform(...)`): stored as what goes
    // in, unless the pipe ends in a schema of its own.
    case "pipe":
      return fromZod(zodDef(def.out!).type === "transform" ? def.in! : def.out!);
    default:
      throw new Error(`no Shape for a zod ${def.type}`);
  }
}

/** Every way `actual` differs from `expected`, one line per difference. */
function differences(expected: Shape, actual: Shape, path: string): string[] {
  if (expected.type !== actual.type) return [`${path}: ${expected.type} in the wire schema, ${actual.type} in Convex`];
  if (expected.type === "enum" && actual.type === "enum") {
    const a = expected.values.join("|");
    const b = actual.values.join("|");
    return a === b ? [] : [`${path}: ${a} in the wire schema, ${b} in Convex`];
  }
  if (expected.type === "array" && actual.type === "array") return differences(expected.of, actual.of, `${path}[]`);
  if (expected.type === "record" && actual.type === "record") {
    return [
      ...differences(expected.key, actual.key, `${path}<key>`),
      ...differences(expected.value, actual.value, `${path}<value>`),
    ];
  }
  if (expected.type === "object" && actual.type === "object") {
    const out: string[] = [];
    for (const [name, field] of Object.entries(expected.fields)) {
      const other = actual.fields[name];
      if (!other) {
        out.push(`${path}.${name}: missing from Convex`);
        continue;
      }
      if (field.optional !== other.optional) {
        out.push(`${path}.${name}: ${field.optional ? "optional" : "required"} in the wire schema, not in Convex`);
      }
      out.push(...differences(field.shape, other.shape, `${path}.${name}`));
    }
    for (const name of Object.keys(actual.fields)) {
      if (!(name in expected.fields)) out.push(`${path}.${name}: in Convex, not in the wire schema`);
    }
    return out;
  }
  return [];
}

/** Metadata the backend sets on a report and never takes from a client, so
 *  the wire schema leaves it out (see packages/server/src/schema.ts). Convex
 *  stores it all the same; the compile-time check below holds it to the
 *  shared type. */
const BACKEND_SET_METADATA = ["source", "reviewLink"];

describe("the Convex validators and the wire format", () => {
  it("take every field of a report's metadata, as the wire format does", () => {
    const convex = fromConvex(capturedMetadata) as Extract<Shape, { type: "object" }>;
    const fromClients = Object.fromEntries(
      Object.entries(convex.fields).filter(([name]) => !BACKEND_SET_METADATA.includes(name)),
    );
    expect(differences(fromZod(metadataSchema), { type: "object", fields: fromClients }, "metadata")).toEqual([]);
    for (const name of BACKEND_SET_METADATA) expect(convex.fields[name]?.optional, `metadata.${name}`).toBe(true);
  });

  it("take every field of a report's region, as the wire format does", () => {
    expect(differences(fromZod(regionSchema), fromConvex(region), "region")).toEqual([]);
  });

  it("notice a field missing from Convex", () => {
    // the check itself: drop one field and it is found
    const { component: _dropped, ...rest } = (fromConvex(region) as Extract<Shape, { type: "object" }>).fields;
    expect(differences(fromZod(regionSchema), { type: "object", fields: rest }, "region")).toEqual([
      "region.component: missing from Convex",
    ]);
  });
});

// --- Postgres tables against Convex tables ---

/** Convex's name for each Postgres table it keeps under another name. */
const CONVEX_TABLE: Record<string, string> = {
  accounts: "authAccounts",
  integrationConnections: "connections",
  projectDestinations: "destinations",
};

/** Postgres tables Convex has no need of, and why. */
const POSTGRES_ONLY: Record<string, string> = {
  sessions: "Auth.js keeps sessions in a JWT (src/auth/config.ts); the Drizzle adapter only wants the table to exist",
};

/** Convex fields with no Postgres column, and why. */
const CONVEX_ONLY: Record<string, string[]> = {
  // ownerId: rows from before Teams, which migrations:teams moves over.
  // The counts & indexes: Convex keeps them up to date rather than scanning issues.
  projects: ["ownerId", "issueCount", "featureRequestCount", "issueIndex", "usageIndex"],
  // Kept up to date by features.toggleVote and features.merge so listing and
  // counting votes never scans featureVotes; Postgres aggregates with COUNT.
  // commentCount is the same for featureComments.
  features: ["voteCount", "commentCount"],
  connections: ["ownerId"],
  // The issue's project, for an index of a project's open threads (the
  // unresolved filter in convex/issues.ts); Postgres joins issues instead.
  issueComments: ["projectId"],
};

/** Convex fields kept as one object where Postgres keeps several columns:
 *  the field stands for those columns, and takes null when they're null. */
const CONVEX_GROUPED: Record<string, Record<string, string[]>> = {
  // Why Tellfix paused a webhook (src/store/webhook-health.ts).
  destinations: { autoPaused: ["autoPausedAt", "autoPausedFailures", "autoPausedError"] },
};

/** Convex tables with no Postgres table: file storage's key map, the substring index, and daily usage buckets. */
const CONVEX_ONLY_TABLES = ["files", "issueSearch", "usageBuckets"];

const convexTables = (schema as unknown as { tables: Record<string, { validator: GenericValidator }> }).tables;

const pgTables = Object.entries(pg as Record<string, unknown>).filter((entry): entry is [string, PgTable] =>
  is(entry[1], PgTable),
);

describe("the Convex schema and the Postgres schema", () => {
  it("have the same tables", () => {
    const mapped = pgTables
      .map(([name]) => name)
      .filter((name) => !(name in POSTGRES_ONLY))
      .map((name) => CONVEX_TABLE[name] ?? name);
    expect([...mapped, ...CONVEX_ONLY_TABLES].sort()).toEqual(Object.keys(convexTables).sort());
  });

  it.each(pgTables.filter(([name]) => !(name in POSTGRES_ONLY)))(
    "have the same fields in %s, null where Postgres allows null",
    (name, table) => {
      const convexName = CONVEX_TABLE[name] ?? name;
      const fields = fromConvex(convexTables[convexName]!.validator) as Extract<Shape, { type: "object" }>;
      const columns = getTableColumns(table);
      const problems: string[] = [];
      const grouped = Object.entries(CONVEX_GROUPED[convexName] ?? {});
      for (const [column, def] of Object.entries(columns)) {
        const group = grouped.find(([, cols]) => cols.includes(column))?.[0];
        const field = fields.fields[group ?? column];
        if (!field) {
          problems.push(`${convexName}.${column}: missing from Convex`);
          continue;
        }
        const takesNull =
          field.shape.type === "null" ||
          (field.shape.type === "union" && field.shape.of.some((m) => m.type === "null"));
        // Auth.js leaves its optional account fields out rather than null
        if (!def.notNull && !takesNull && !field.optional) {
          problems.push(`${convexName}.${column}: nullable in Postgres, never null in Convex`);
        }
      }
      for (const field of Object.keys(fields.fields)) {
        const isGroup = grouped.some(([name]) => name === field);
        if (!(field in columns) && !isGroup && !CONVEX_ONLY[convexName]?.includes(field)) {
          problems.push(`${convexName}.${field}: in Convex, not in Postgres`);
        }
      }
      expect(problems).toEqual([]);
    },
  );
});

// --- the shared types against what Convex validates (compile time) ---

/** True only when A and B are the same type. */
// eslint-disable-next-line typescript/no-unnecessary-type-parameters -- the usual exact-equality test: T is never meant to be inferred
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** Optional fields read as `T | undefined` on one side and `T` on the other;
 *  this makes them agree, all the way down. */
type Plain<T> = T extends string | number | boolean | null | undefined
  ? T
  : T extends readonly (infer U)[]
    ? Plain<U>[]
    : { [K in keyof T]: Plain<Exclude<T[K], undefined>> };

const sameTypes: Array<true> = [
  true satisfies Same<Plain<Infer<typeof capturedMetadata>>, Plain<CapturedMetadata>>,
  true satisfies Same<Plain<Infer<typeof region>>, Plain<Region>>,
  // teams and discord keep an empty config, which the types spell
  // differently (Record<string, never> and {}); the others must match
  true satisfies Same<Plain<Infer<typeof githubConfig>>, Plain<GithubDestinationConfig>>,
  true satisfies Same<Plain<Infer<typeof azureDevopsConfig>>, Plain<AzureDevopsDestinationConfig>>,
  true satisfies Same<Plain<Infer<typeof slackConfig>>, Plain<SlackDestinationConfig>>,
  true satisfies Same<Plain<Infer<typeof linearConfig>>, Plain<LinearDestinationConfig>>,
  true satisfies Same<Plain<Infer<typeof shortcutConfig>>, Plain<ShortcutDestinationConfig>>,
  true satisfies Same<Plain<Infer<typeof gitlabConfig>>, Plain<GitlabDestinationConfig>>,
  true satisfies Same<Plain<Infer<typeof jiraConfig>>, Plain<JiraDestinationConfig>>,
  true satisfies Same<Plain<Infer<typeof clickupConfig>>, Plain<ClickupDestinationConfig>>,
  true satisfies Same<Plain<Infer<typeof trelloConfig>>, Plain<TrelloDestinationConfig>>,
  true satisfies Same<Plain<Infer<typeof asanaConfig>>, Plain<AsanaDestinationConfig>>,
  true satisfies Same<Plain<Infer<typeof zendeskConfig>>, Plain<ZendeskDestinationConfig>>,
  true satisfies Same<Plain<Infer<typeof intercomConfig>>, Plain<IntercomDestinationConfig>>,
  true satisfies Same<Plain<Infer<typeof notionConfig>>, Plain<NotionDestinationConfig>>,
  true satisfies Same<Plain<Infer<typeof mondayConfig>>, Plain<MondayDestinationConfig>>,
  true satisfies Same<Plain<Infer<typeof basecampConfig>>, Plain<BasecampDestinationConfig>>,
  true satisfies Same<Plain<Infer<typeof wrikeConfig>>, Plain<WrikeDestinationConfig>>,
  true satisfies Same<Plain<Infer<typeof teamworkConfig>>, Plain<TeamworkDestinationConfig>>,
  true satisfies Same<Plain<Infer<typeof webhookConfig>>, Plain<WebhookDestinationConfig>>,
  true satisfies Same<Infer<typeof webhookEventType>, WebhookEventType>,
  true satisfies Same<Infer<typeof issueStatus>, IssueStatus>,
  true satisfies Same<Infer<typeof issuePriority>, IssuePriority>,
  true satisfies Same<Infer<typeof issueCloseReason>, IssueCloseReason>,
  true satisfies Same<Infer<typeof issueEventKind>, IssueEvent["kind"]>,
  true satisfies Same<Infer<typeof issueKind>, IssueKind>,
  true satisfies Same<Infer<typeof importance>, Importance>,
  true satisfies Same<Infer<typeof featureStatus>, FeatureStatus>,
  true satisfies Same<Infer<typeof transcriptStatus>, TranscriptStatus>,
  true satisfies Same<Infer<typeof provider>, IntegrationProvider>,
  true satisfies Same<Infer<typeof connectionAuth>, ConnectionAuth>,
  true satisfies Same<Infer<typeof connectionStatus>, ConnectionStatus>,
  true satisfies Same<Infer<typeof commentSyncStatus>, CommentSyncStatus>,
  true satisfies Same<Infer<typeof commentSyncErrorCode>, CommentSyncErrorCode>,
];
void sameTypes;
