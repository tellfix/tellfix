import type { NotionDestinationConfig, NotionPropertyRef, NotionStatusMapping } from "@tellfix/shared";

import { errorMessage, type DeliveryResult, type Destination, type FetchLike } from "../destination.ts";
import { isRecord } from "../json.ts";
import { importanceLabel, kindLabel, renderTicketNotion, type NotionBlock, type Ticket } from "../ticket.ts";
import { propertyOf } from "./catalog.ts";
import {
  NOTION_APP_URL,
  UPLOAD_TIMEOUT_MS,
  notionErrorCode,
  notionErrorMessage,
  notionId,
  notionRequest,
  seg,
  str,
} from "./client.ts";

/** Which of the data source's properties get what. */
export type NotionMapping = Pick<NotionDestinationConfig, "title" | "status" | "kind" | "importance">;

export interface NotionPagesOptions {
  token: string;
  dataSourceId: string;
  mapping: NotionMapping;
  apiUrl?: string;
  /** Where links to pages point. https://www.notion.so by default. */
  appUrl?: string;
  fetch?: FetchLike;
}

/** Blocks one request takes, when a page is made or appended to. */
const BLOCKS_PER_REQUEST = 100;

/**
 * A destination that makes one page per report in a Notion data source: the
 * title, the mapped properties (the status's open value, the kind, a
 * feature request's importance) and the report as blocks. The screenshot
 * (or the crop) goes up first through Notion's File Upload API and is shown
 * from Notion's copy; when it won't go up (a free workspace takes 5 MiB a
 * file) the image block links the public copy instead. Notion takes 100
 * blocks a request: the rest are appended. A property that was deleted or
 * changed type in Notion is named in the delivery's error; with a status
 * mapped, its options are checked before every page, since the done option
 * isn't sent until later.
 */
export function notionPages(options: NotionPagesOptions): Destination {
  return {
    kind: "notion",
    async deliver(ticket: Ticket): Promise<DeliveryResult> {
      try {
        if (options.mapping.status && options.mapping.status.property.type !== "checkbox") {
          // The done option is only ever sent when a report is resolved, so a
          // page being made can't show it was deleted: look before filing, so
          // it fails here, named, not as a sync that quietly stops working.
          const drift = await schemaDrift(options);
          if (drift) return { ok: false, status: 400, error: drift };
        }
        const imageUpload = await uploadImage(options, ticket);
        const properties = pageProperties(options.mapping, ticket);
        const create = (blocks: NotionBlock[]) =>
          notionRequest({
            method: "POST",
            path: "/pages",
            token: options.token,
            body: {
              parent: { type: "data_source_id", data_source_id: options.dataSourceId },
              properties,
              children: blocks.slice(0, BLOCKS_PER_REQUEST),
            },
            apiUrl: options.apiUrl,
            fetch: options.fetch,
          });
        let { blocks } = renderTicketNotion(ticket, imageUpload ? { imageUpload } : {});
        let res = await create(blocks);
        if (res.status === 400) {
          const drift = await schemaDrift(options);
          if (drift) return { ok: false, status: res.status, error: drift };
          if (imageUpload) {
            // An upload Notion won't attach after all: the public link.
            ({ blocks } = renderTicketNotion(ticket));
            res = await create(blocks);
          }
        }
        if (res.status !== 200 && res.status !== 201)
          return { ok: false, status: res.status, error: notionErrorMessage(res.status, res.body) };
        const id = isRecord(res.body) ? str(res.body.id) : undefined;
        if (!id) return { ok: false, status: res.status, error: "Notion returned an unexpected page body" };
        await appendRest(options, id, blocks.slice(BLOCKS_PER_REQUEST));
        // In Notion's dashed form, as its events name the page.
        return { ok: true, externalId: notionId(id) ?? id, url: notionPageUrl(id, options.appUrl) };
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
    },
  };
}

/** The page's properties, keyed by property id so a renamed one still works. */
export function pageProperties(mapping: NotionMapping, ticket: Ticket): Record<string, unknown> {
  const { title } = renderTicketNotion(ticket);
  const properties: Record<string, unknown> = {
    [mapping.title.id]: { title: [{ type: "text", text: { content: title } }] },
  };
  if (mapping.status) {
    const open = statusValue(mapping.status, false);
    // A select with nothing to start in is left empty.
    if (open !== null) properties[mapping.status.property.id] = open;
  }
  if (mapping.kind) properties[mapping.kind.id] = choice(mapping.kind, kindLabel(ticket.kind));
  if (mapping.importance && ticket.kind === "feature" && ticket.importance) {
    properties[mapping.importance.id] = choice(mapping.importance, importanceLabel(ticket.importance));
  }
  return properties;
}

/** A select or multi-select set to one option by name: Notion adds an option
 *  that doesn't exist yet. */
function choice(property: NotionPropertyRef, name: string): unknown {
  return property.type === "multi_select" ? { multi_select: [{ name }] } : { select: { name } };
}

/** The status property's value for a page that is done, or not. Null leaves
 *  a select that has no open option empty when a page is made. */
function statusValue(status: NotionStatusMapping, done: boolean): Record<string, unknown> | null {
  switch (status.property.type) {
    case "checkbox":
      return { checkbox: done };
    case "status": {
      const s = status as Extract<NotionStatusMapping, { property: { type: "status" } }>;
      return { status: { id: (done ? s.done : s.open).id } };
    }
    case "select": {
      const s = status as Extract<NotionStatusMapping, { property: { type: "select" } }>;
      const option = done ? s.done : s.open;
      return option ? { select: { id: option.id } } : null;
    }
  }
}

/** Uploads the image the page shows (the crop, else the screenshot) through
 *  Notion's File Upload API: its upload's id, or undefined to link the
 *  public copy instead. */
async function uploadImage(options: NotionPagesOptions, ticket: Ticket): Promise<string | undefined> {
  const file = ticket.links.crop || ticket.files?.crop ? ticket.files?.crop : ticket.files?.screenshot;
  if (!file) return undefined;
  try {
    const made = await notionRequest({
      method: "POST",
      path: "/file_uploads",
      token: options.token,
      body: { mode: "single_part", filename: file.name, content_type: file.contentType },
      apiUrl: options.apiUrl,
      fetch: options.fetch,
    });
    const id = isRecord(made.body) ? str(made.body.id) : undefined;
    if (made.status !== 200 || !id) {
      console.error(
        `[integrations] Notion would not start a file upload: ${notionErrorMessage(made.status, made.body)}`,
      );
      return undefined;
    }
    const form = new FormData();
    const bytes = await file.load();
    form.append("file", new Blob([bytes as Uint8Array<ArrayBuffer>], { type: file.contentType }), file.name);
    const sent = await notionRequest({
      method: "POST",
      path: `/file_uploads/${seg(id)}/send`,
      token: options.token,
      body: form,
      apiUrl: options.apiUrl,
      timeoutMs: UPLOAD_TIMEOUT_MS,
      fetch: options.fetch,
    });
    if (sent.status !== 200 || !isRecord(sent.body) || sent.body.status !== "uploaded") {
      // Too big for the workspace's plan, most likely.
      console.error(
        `[integrations] Notion would not take the screenshot: ${notionErrorMessage(sent.status, sent.body)}`,
      );
      return undefined;
    }
    return id;
  } catch (err) {
    console.error("[integrations] could not upload the screenshot to Notion:", errorMessage(err));
    return undefined;
  }
}

/** Appends what didn't fit in the request that made the page, 100 blocks at
 *  a time. The page is filed either way: a failure is logged. */
async function appendRest(options: NotionPagesOptions, pageId: string, rest: NotionBlock[]): Promise<void> {
  for (let at = 0; at < rest.length; at += BLOCKS_PER_REQUEST) {
    try {
      const res = await notionRequest({
        method: "PATCH",
        path: `/blocks/${seg(pageId)}/children`,
        token: options.token,
        body: { children: rest.slice(at, at + BLOCKS_PER_REQUEST) },
        apiUrl: options.apiUrl,
        fetch: options.fetch,
      });
      if (res.status !== 200) {
        console.error(
          `[integrations] Notion would not add the rest of page ${pageId}: ${notionErrorMessage(res.status, res.body)}`,
        );
        return;
      }
    } catch (err) {
      console.error(`[integrations] could not add the rest of Notion page ${pageId}:`, errorMessage(err));
      return;
    }
  }
}

/**
 * Why Notion refused the page, when it is the data source's schema: a mapped
 * property gone or changed type since the destination was saved, or a
 * mapped option gone. Null when the schema still matches, or can't be read.
 */
async function schemaDrift(options: NotionPagesOptions): Promise<string | null> {
  let res;
  try {
    res = await notionRequest({
      method: "GET",
      path: `/data_sources/${seg(options.dataSourceId)}`,
      token: options.token,
      apiUrl: options.apiUrl,
      fetch: options.fetch,
    });
  } catch {
    return null;
  }
  if (res.status === 404)
    return "Notion's data source is gone, or no longer shared with Tellfix. Pick it again in Settings.";
  if (res.status !== 200 || !isRecord(res.body) || !isRecord(res.body.properties)) return null;
  return driftIn(options.mapping, res.body.properties);
}

/** What in `mapping` no longer matches a data source's `properties` (as Notion
 *  answers them, keyed by name); null when everything does. */
export function driftIn(mapping: NotionMapping, raw: Record<string, unknown>): string | null {
  const byId = new Map(
    Object.entries(raw).flatMap(([name, p]) => {
      const prop = propertyOf(name, p);
      return prop ? [[prop.id, prop] as const] : [];
    }),
  );
  const fix = "Map it again in Settings.";
  // Each still the type it was mapped as: a value is sent in that type's
  // shape, so even a select turned multi-select is refused.
  const check = (ref: NotionPropertyRef | undefined): string | null => {
    if (!ref) return null;
    const now = byId.get(ref.id);
    if (!now) return `The Notion property "${ref.name}" was deleted. ${fix}`;
    if (now.type !== ref.type)
      return `The Notion property "${now.name}" is no longer a ${ref.type.replace("_", "-")} property. ${fix}`;
    return null;
  };
  const status = mapping.status;
  const problem = check(mapping.title) ?? check(status?.property) ?? check(mapping.kind) ?? check(mapping.importance);
  if (problem) return problem;
  if (status && "done" in status) {
    const options = byId.get(status.property.id)?.options ?? [];
    for (const option of [status.done, status.open]) {
      if (option && !options.some((o) => o.id === option.id))
        return `The option "${option.name}" of "${status.property.name}" was deleted in Notion. ${fix}`;
    }
  }
  return null;
}

/** Where a page is opened: `https://www.notion.so/<id, no dashes>`, which
 *  Notion keeps however the page is renamed. */
export function notionPageUrl(pageId: string, appUrl = NOTION_APP_URL): string {
  return `${appUrl}/${pageId.replaceAll("-", "")}`;
}

/** The page id in a link `notionPageUrl` made; null for anything else. */
export function parseNotionPageUrl(url: string): string | null {
  const match = /\/([0-9a-f]{32})$/i.exec(url);
  return match?.[1] ? notionId(match[1]) : null;
}

export interface NotionPageRef {
  pageId: string;
  token: string;
  status: NotionStatusMapping;
  apiUrl?: string;
  fetch?: FetchLike;
}

export type NotionResult<T> = ({ ok: true } & T) | { ok: false; status?: number; code?: string; error: string };

/** Whether the page is done now, by its status property. `status` is
 *  Notion's on failure; a status property gone from the page is a 400. */
export async function getNotionPageStatus(
  ref: NotionPageRef,
): Promise<NotionResult<{ done: boolean; inTrash: boolean }>> {
  let res;
  try {
    res = await notionRequest({
      method: "GET",
      path: `/pages/${seg(ref.pageId)}`,
      token: ref.token,
      apiUrl: ref.apiUrl,
      fetch: ref.fetch,
    });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 200)
    return {
      ok: false,
      status: res.status,
      code: notionErrorCode(res.body),
      error: notionErrorMessage(res.status, res.body),
    };
  const page = isRecord(res.body) ? res.body : {};
  const props = isRecord(page.properties) ? Object.values(page.properties).filter(isRecord) : [];
  const value = props.find((p) => p.id === ref.status.property.id);
  if (!value) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      error: `The Notion property "${ref.status.property.name}" was deleted. Map it again in Settings.`,
    };
  }
  return { ok: true, done: isDoneValue(ref.status, value), inTrash: page.in_trash === true };
}

/** Whether a page's value of the status property means done. */
function isDoneValue(status: NotionStatusMapping, value: Record<string, unknown>): boolean {
  if (status.property.type === "checkbox") return value.checkbox === true;
  const held = value[status.property.type];
  if (!("done" in status) || !isRecord(held)) return false;
  return held.id === status.done.id;
}

/** Moves the page to done, or back to open. */
export async function setNotionPageDone(ref: NotionPageRef, done: boolean): Promise<NotionResult<object>> {
  // A select with no open option is cleared.
  const value = statusValue(ref.status, done) ?? { select: null };
  let res;
  try {
    res = await notionRequest({
      method: "PATCH",
      path: `/pages/${seg(ref.pageId)}`,
      token: ref.token,
      body: { properties: { [ref.status.property.id]: value } },
      apiUrl: ref.apiUrl,
      fetch: ref.fetch,
    });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 200)
    return {
      ok: false,
      status: res.status,
      code: notionErrorCode(res.body),
      error: notionErrorMessage(res.status, res.body),
    };
  return { ok: true };
}
