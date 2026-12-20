import type { JiraField, JiraFieldKind, JiraIssueType, JiraIssueTypeInfo, JiraProject, JiraRef } from "@tellfix/shared";

import type { FetchLike, TokenSource } from "../destination.ts";
import { idOf, isRecord, jiraCall, jiraUrl, records, str } from "./client.ts";

export interface JiraCatalogOptions {
  cloudId: string;
  token: TokenSource;
  apiUrl?: string;
  fetch?: FetchLike;
}

/** Lookups for setting a destination up. These throw `JiraApiError`. */
export interface JiraCatalog {
  /** Projects the connected account can create issues in, by name. */
  projects(): Promise<JiraProject[]>;
  /** Issue types a report can become in the project: sub-tasks are left out,
   *  since they need a parent. */
  issueTypes(project: string): Promise<JiraIssueType[]>;
  issueType(project: string, issueTypeId: string): Promise<JiraIssueTypeInfo>;
}

/** Fields Tellfix fills itself, or Jira does: never asked of the admin. */
const FILLED = new Set([
  "summary",
  "description",
  "environment",
  "project",
  "issuetype",
  "labels",
  "priority",
  "reporter",
  "attachment",
  "issuelinks",
]);
const PAGE_SIZE = 50;
/** A guard against a server that never stops paging: 2,500 rows is past any picker. */
const MAX_PAGES = 50;

export function jira(options: JiraCatalogOptions): JiraCatalog {
  const get = (path: string, query: Record<string, string | undefined> = {}) =>
    jiraCall({
      method: "GET",
      url: jiraUrl(options.apiUrl, options.cloudId, path, query),
      token: options.token,
      fetch: options.fetch,
    });

  /** Every page of a list that pages with startAt, under `key`. */
  async function all(path: string, key: string[], query: Record<string, string> = {}) {
    const rows: Record<string, unknown>[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const body = await get(path, { ...query, startAt: String(page * PAGE_SIZE), maxResults: String(PAGE_SIZE) });
      if (!isRecord(body)) break;
      const batch = records(key.map((k) => body[k]).find(Array.isArray));
      rows.push(...batch);
      const total = typeof body.total === "number" ? body.total : undefined;
      if (body.isLast === true || batch.length === 0 || (total !== undefined && rows.length >= total)) break;
      if (body.isLast === undefined && total === undefined && batch.length < PAGE_SIZE) break;
    }
    return rows;
  }

  return {
    async projects() {
      const rows = await all("project/search", ["values"], { action: "create", orderBy: "name" });
      return rows
        .flatMap((r): JiraProject[] => {
          const id = idOf(r.id);
          const key = str(r.key);
          const name = str(r.name);
          return id && key && name ? [{ id, key, name }] : [];
        })
        .sort((a, b) => byName(a.name, b.name));
    },

    async issueTypes(project) {
      const rows = await all(`issue/createmeta/${encodeURIComponent(project)}/issuetypes`, ["issueTypes", "values"]);
      return rows.flatMap((r): JiraIssueType[] => {
        const id = idOf(r.id);
        const name = str(r.name);
        return id && name && r.subtask !== true ? [{ id, name }] : [];
      });
    },

    async issueType(project, issueTypeId) {
      const fields = await all(
        `issue/createmeta/${encodeURIComponent(project)}/issuetypes/${encodeURIComponent(issueTypeId)}`,
        ["fields", "values"],
      );
      const byId = new Map(fields.map((f) => [idOf(f.fieldId) ?? idOf(f.key) ?? "", f]));
      const priority = byId.get("priority");
      const required: JiraField[] = [];
      const unsupported: JiraIssueTypeInfo["unsupported"] = [];
      for (const [id, f] of byId) {
        if (!id || f.required !== true || f.hasDefaultValue === true || FILLED.has(id)) continue;
        const name = str(f.name) ?? id;
        const kind = kindOf(f);
        if (kind) required.push({ id, name, kind, allowedValues: allowedOf(f) });
        else unsupported.push({ id, name });
      }
      return {
        environment: byId.has("environment"),
        labels: byId.has("labels"),
        ...(priority && { priorities: allowedOf(priority) }),
        required,
        unsupported,
      };
    },
  };
}

/** How Tellfix can fill a field, from its schema; undefined when it can't (a
 *  user, a date, a cascading select...). */
function kindOf(f: Record<string, unknown>): JiraFieldKind | undefined {
  const schema = isRecord(f.schema) ? f.schema : {};
  const type = str(schema.type);
  const items = str(schema.items);
  const allowed = allowedOf(f).length > 0;
  if (type === "array" && allowed && (items === "option" || items === "component" || items === "version"))
    return "options";
  if (allowed && (type === "option" || type === "priority" || type === "component" || type === "version"))
    return "option";
  if (type === "string" && !allowed) return "text";
  if (type === "number" && !allowed) return "number";
  return undefined;
}

function allowedOf(f: Record<string, unknown>): JiraRef[] {
  return records(f.allowedValues).flatMap((v): JiraRef[] => {
    const id = idOf(v.id);
    const name = str(v.name) ?? str(v.value);
    return id && name ? [{ id, name }] : [];
  });
}

function byName(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: "base" });
}
