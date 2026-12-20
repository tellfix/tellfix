import type { NotionDataSource, NotionProperty, NotionPropertyType, NotionSchema } from "@tellfix/shared";

import type { FetchLike } from "../destination.ts";
import { isRecord } from "../json.ts";
import { NotionApiError, arrayOf, notionData, plainText, seg, str } from "./client.ts";

export interface NotionCatalogOptions {
  token: string;
  apiUrl?: string;
  fetch?: FetchLike;
}

/** Lookups for setting a destination up. These throw `NotionApiError`. */
export interface NotionCatalog {
  /** The data sources (a database's tables of pages) the person shared with
   *  the integration when they approved it, by name, without trashed ones. */
  dataSources(): Promise<NotionDataSource[]>;
  /** One data source and its properties of the kinds a destination maps; a
   *  404 when it is gone or no longer shared. */
  schema(dataSourceId: string): Promise<NotionSchema>;
}

const MAPPED: readonly NotionPropertyType[] = ["title", "status", "select", "multi_select", "checkbox", "rich_text"];
/** 100 a page: 1,000 data sources is far more than anyone shares. */
const MAX_PAGES = 10;

export function notion(options: NotionCatalogOptions): NotionCatalog {
  return {
    async dataSources() {
      const out: NotionDataSource[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const body = await notionData({
          method: "POST",
          path: "/search",
          body: {
            filter: { property: "object", value: "data_source" },
            page_size: 100,
            ...(cursor && { start_cursor: cursor }),
          },
          ...options,
        });
        for (const r of arrayOf(body.results)) {
          const id = str(r.id);
          if (!id || r.object !== "data_source" || r.in_trash === true) continue;
          out.push({ id, name: plainText(r.title).trim() || "Untitled" });
        }
        cursor = body.has_more === true ? str(body.next_cursor) : undefined;
        if (!cursor) break;
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    },
    async schema(dataSourceId) {
      const body = await notionData({ method: "GET", path: `/data_sources/${seg(dataSourceId)}`, ...options });
      const id = str(body.id);
      if (!id || !isRecord(body.properties))
        throw new NotionApiError(502, "Notion returned an unexpected data source body");
      if (body.in_trash === true) throw new NotionApiError(404, "That data source is in Notion's trash");
      const properties: NotionProperty[] = [];
      for (const [name, raw] of Object.entries(body.properties)) {
        const p = propertyOf(name, raw);
        if (p) properties.push(p);
      }
      return { id, name: plainText(body.title).trim() || "Untitled", properties };
    },
  };
}

/** One schema property, with its options for a status or select; null for a
 *  kind no destination maps. */
export function propertyOf(name: string, raw: unknown): NotionProperty | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  const type = str(raw.type) as NotionPropertyType | undefined;
  if (!id || !type || !MAPPED.includes(type)) return null;
  const property: NotionProperty = { id, name: str(raw.name) ?? name, type };
  if (type === "status" || type === "select" || type === "multi_select") {
    const config = isRecord(raw[type]) ? raw[type] : {};
    // A status's groups (To-do, In progress, Complete) say which options are which.
    const groups = arrayOf(config.groups).flatMap((g) => {
      const ids = Array.isArray(g.option_ids) ? g.option_ids.filter((o): o is string => typeof o === "string") : [];
      const group = str(g.name);
      return group ? ids.map((o) => [o, group] as const) : [];
    });
    const groupOf = new Map(groups);
    property.options = arrayOf(config.options).flatMap((o) => {
      const oid = str(o.id);
      const oname = str(o.name);
      if (!oid || oname === undefined) return [];
      const color = str(o.color);
      const group = groupOf.get(oid);
      return [{ id: oid, name: oname, ...(color && { color }), ...(group && { group }) }];
    });
  }
  return property;
}
