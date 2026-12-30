import { errorMessage, type DeliveryResult, type Destination, type FetchLike } from "../destination.ts";
import { isRecord } from "../json.ts";
import { renderTicketMonday, type Ticket, type TicketFiles } from "../ticket.ts";
import { uploadTicketFiles } from "../uploads.ts";
import { arrayOf, failure, idOf, mondayErrorMessage, mondayRequest, mondayUpload, unreachable } from "./client.ts";

export interface MondayItemsOptions {
  token: string;
  boardId: string;
  /** The group new items go in. Absent: the board's top group. */
  groupId?: string;
  /** The group feature requests go in instead. Absent: `groupId`. */
  featureGroupId?: string;
  /** The status column, and the label (its id) a new item starts with. */
  status?: { columnId: string; openLabelId?: number };
  /** Where links to items point: `https://<account slug>.monday.com`. */
  appUrl: string;
  apiUrl?: string;
  fetch?: FetchLike;
}

/** What goes up. Files upload side by side and attach as each one lands, so
 *  the order an update lists them in can vary. */
const UPLOADS = ["crop", "screenshot", "video", "audio"] as const satisfies ReadonlyArray<keyof TicketFiles>;

/**
 * A destination that makes one monday.com item per report on a board, in a
 * group, with the status column at the open label when one is set. An item
 * has no description, so the report goes in an update on it (the item's
 * first comment), and the files are uploaded to that update. The update
 * names the files as attached; any that wouldn't upload get their public
 * links in a reply to it. An update monday won't take leaves the item filed,
 * with a short reply linking the report in Tellfix.
 */
export function mondayItems(options: MondayItemsOptions): Destination {
  return {
    kind: "monday",
    async deliver(ticket: Ticket): Promise<DeliveryResult> {
      try {
        const group = ticket.kind === "feature" ? (options.featureGroupId ?? options.groupId) : options.groupId;
        const status = options.status;
        const columnValues =
          status?.openLabelId !== undefined ? { [status.columnId]: { index: status.openLabelId } } : undefined;
        const files = UPLOADS.filter((k) => ticket.files?.[k]);
        const rendered = renderTicketMonday(ticket, { attached: files });
        const res = await mondayRequest({
          query:
            "mutation ($board: ID!, $group: String, $name: String!, $values: JSON) { create_item(board_id: $board, group_id: $group, item_name: $name, column_values: $values) { id } }",
          variables: {
            board: options.boardId,
            ...(group && { group }),
            name: rendered.title,
            ...(columnValues && { values: JSON.stringify(columnValues) }),
          },
          ...via(options),
        });
        const failed = failure(res);
        if (failed) return { ok: false, status: failed.status, error: failed.error };
        const id = isRecord(res.data?.create_item) ? idOf(res.data.create_item.id) : undefined;
        if (!id) return { ok: false, status: res.status, error: "Monday.com returned an unexpected item" };

        const update = await addUpdate(options, id, rendered.body);
        if (update) {
          const missing = await attach(options, update, ticket, files);
          const links = missing.length > 0 ? linksFor(ticket, missing) : null;
          if (links) await reply(options, id, update, links);
        } else {
          await reply(
            options,
            id,
            undefined,
            `<p>The report is in Tellfix: <a href="${attr(ticket.links.dashboard)}">open it there</a>.</p>`,
          );
        }
        return { ok: true, externalId: id, url: mondayItemUrl(options.appUrl, options.boardId, id) };
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
    },
  };
}

/** Posts the report as the item's first update; its id, or undefined (logged). */
async function addUpdate(options: MondayItemsOptions, itemId: string, body: string): Promise<string | undefined> {
  try {
    const res = await mondayRequest({
      query: "mutation ($item: ID!, $body: String!) { create_update(item_id: $item, body: $body) { id } }",
      variables: { item: itemId, body },
      ...via(options),
    });
    const failed = failure(res);
    const id = isRecord(res.data?.create_update) ? idOf(res.data.create_update.id) : undefined;
    if (failed || !id) {
      console.error(
        `[integrations] monday.com would not add the report to item ${itemId}: ${failed?.error ?? "no update id"}`,
      );
      return undefined;
    }
    return id;
  } catch (err) {
    console.error(`[integrations] monday.com would not add the report to item ${itemId}:`, errorMessage(err));
    return undefined;
  }
}

/** Uploads the ticket's files to the update, one request each. Returns the
 *  ones that didn't go up. */
async function attach(
  options: MondayItemsOptions,
  updateId: string,
  ticket: Ticket,
  keys: ReadonlyArray<keyof TicketFiles>,
): Promise<Array<keyof TicketFiles>> {
  const settled = await uploadTicketFiles({
    files: ticket.files,
    keys,
    upload: async ({ file, bytes }) => {
      const res = await mondayUpload({
        // The update's id is ours, from monday: safe to write into the document.
        query: `mutation ($file: File!) { add_file_to_update(update_id: ${JSON.stringify(updateId)}, file: $file) { id } }`,
        file: { bytes, name: file.name, contentType: file.contentType },
        ...via(options),
      });
      const failed = failure(res);
      if (failed || !isRecord(res.data?.add_file_to_update)) {
        return { ok: false as const, reason: failed?.error ?? "no asset" };
      }
      return { ok: true as const };
    },
  });
  const missing: Array<keyof TicketFiles> = [];
  for (const entry of settled) {
    if (!entry.ok) {
      console.error(
        `[integrations] monday.com would not take ${entry.key} for update ${updateId}:`,
        errorMessage(entry.error),
      );
      missing.push(entry.key);
    } else if (!entry.value.ok) {
      console.error(
        `[integrations] monday.com would not take ${entry.key} for update ${updateId}: ${entry.value.reason}`,
      );
      missing.push(entry.key);
    }
  }
  return missing;
}

const FILE_LABEL: Record<keyof TicketFiles, string> = {
  crop: "Highlighted region",
  screenshot: "Screenshot",
  video: "Screen recording",
  audio: "Voice note",
};

/** The public links of files that wouldn't upload, as an update's body;
 *  null when none has a web link to give. */
function linksFor(ticket: Ticket, keys: ReadonlyArray<keyof TicketFiles>): string | null {
  const links = keys.flatMap((k) => {
    const href = ticket.links[k];
    return href && /^https?:\/\//i.test(href) ? [`<li><a href="${attr(href)}">${FILE_LABEL[k]}</a></li>`] : [];
  });
  if (links.length === 0) return null;
  return `<p>These files couldn't be uploaded to monday.com:</p>\n<ul>${links.join("")}</ul>`;
}

/** A reply to the update (or a new update, without one). Never throws. */
async function reply(
  options: MondayItemsOptions,
  itemId: string,
  parentId: string | undefined,
  body: string,
): Promise<void> {
  try {
    const res = await mondayRequest({
      query:
        "mutation ($item: ID!, $parent: ID, $body: String!) { create_update(item_id: $item, parent_id: $parent, body: $body) { id } }",
      variables: { item: itemId, ...(parentId && { parent: parentId }), body },
      ...via(options),
    });
    const failed = failure(res);
    if (failed) console.error(`[integrations] monday.com would not add a reply on item ${itemId}: ${failed.error}`);
  } catch (err) {
    console.error(`[integrations] monday.com would not add a reply on item ${itemId}:`, errorMessage(err));
  }
}

function attr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Where an item is opened: `https://<slug>.monday.com/boards/<board>/pulses/<item>`. */
export function mondayItemUrl(appUrl: string, boardId: string, itemId: string): string {
  return `${appUrl}/boards/${encodeURIComponent(boardId)}/pulses/${encodeURIComponent(itemId)}`;
}

/** The board and item in a link `mondayItemUrl` made; null for anything else. */
export function parseMondayItemUrl(url: string): { boardId: string; itemId: string } | null {
  const [, boardId, itemId] = /\/boards\/(\d+)\/pulses\/(\d+)$/.exec(url) ?? [];
  return boardId && itemId ? { boardId, itemId } : null;
}

export interface MondayItemRef {
  itemId: string;
  boardId: string;
  token: string;
  apiUrl?: string;
  fetch?: FetchLike;
}

export type MondayResult<T> = ({ ok: true } & T) | { ok: false; status?: number; error: string };

/**
 * The label (its id) in the item's status column now: null when the column
 * is empty. A 404 when the item is gone or out of reach. `status` is
 * monday's on failure.
 */
export async function getMondayItemStatus(
  ref: MondayItemRef,
  columnId: string,
): Promise<MondayResult<{ labelId: number | null }>> {
  let res;
  try {
    res = await mondayRequest({
      query:
        "query ($ids: [ID!], $columns: [String!]) { items(ids: $ids) { id state column_values(ids: $columns) { id ... on StatusValue { index } } } }",
      variables: { ids: [ref.itemId], columns: [columnId] },
      ...via(ref),
    });
  } catch (err) {
    return unreachable(err);
  }
  const failed = failure(res);
  if (failed) return { ok: false, status: failed.status, error: failed.error };
  const item = arrayOf(res.data?.items)[0];
  if (!item || (item.state !== undefined && item.state !== "active")) {
    return { ok: false, status: 404, error: mondayErrorMessage(404) };
  }
  const value = arrayOf(item.column_values).find((v) => v.id === columnId);
  if (!value) return { ok: false, status: 404, error: `The status column isn't on the board any more` };
  return { ok: true, labelId: typeof value.index === "number" ? value.index : null };
}

/** Sets the item's status column to a label (its id), or clears it (null). */
export async function setMondayItemStatus(
  ref: MondayItemRef,
  columnId: string,
  labelId: number | null,
): Promise<MondayResult<object>> {
  let res;
  try {
    res = await mondayRequest({
      query:
        "mutation ($board: ID!, $item: ID!, $values: JSON!) { change_multiple_column_values(board_id: $board, item_id: $item, column_values: $values) { id } }",
      variables: {
        board: ref.boardId,
        item: ref.itemId,
        values: JSON.stringify({ [columnId]: labelId === null ? null : { index: labelId } }),
      },
      ...via(ref),
    });
  } catch (err) {
    return unreachable(err);
  }
  const failed = failure(res);
  return failed ? { ok: false, status: failed.status, error: failed.error } : { ok: true };
}

function via(ref: { token: string; apiUrl?: string; fetch?: FetchLike }) {
  return { token: ref.token, ...(ref.apiUrl && { apiUrl: ref.apiUrl }), ...(ref.fetch && { fetch: ref.fetch }) };
}
