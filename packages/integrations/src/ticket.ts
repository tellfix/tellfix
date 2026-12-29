import type {
  CapturedMetadata,
  CrashSummary,
  Identity,
  Importance,
  IssueCloseReason,
  IssueKind,
  IssuePriority,
  IssueSentry,
  IssueStatus,
  IssueTriagePatch,
  Region,
} from "@tellfix/shared";
import { environmentRows, isAppReport, placeName } from "@tellfix/cli/src/environment.ts";
import { agoText, crashHeadline, crashKindLabel } from "@tellfix/cli/src/crash.ts";
import { frameLine, sentryRows } from "@tellfix/cli/src/sentry.ts";
import {
  componentText,
  failedRequests,
  requestLine,
  slowInteractionLine,
  timelineLines,
} from "@tellfix/cli/src/timeline.ts";

/** A report as a destination needs it. `links` must work without a session. */
export interface Ticket {
  id: string;
  createdAt: string;
  /** Absent means a bug. */
  kind?: IssueKind;
  importance?: Importance;
  /** Current triage status, when known (used by Slack interactive cards). */
  status?: IssueStatus;
  /** Why the report was closed, when `status` is `closed`. */
  closeReason?: IssueCloseReason | null;
  /** Current triage priority, when known (used by Slack interactive cards). */
  priority?: IssuePriority;
  /** Display name of the current assignee (never an email). */
  assigneeName?: string;
  text?: string;
  transcript?: string;
  metadata: CapturedMetadata;
  region?: Region;
  links: TicketLinks;
  /** What the user did before the report, oldest first, `at` in ms from the
   *  first step: from a native app's events. A ticket shows the last few. */
  steps?: TicketStep[];
  /** From a native app after a crash: what the system recorded. */
  crash?: CrashSummary;
  /** The page's Sentry ids, the Sentry organization's slug for links, and the
   *  event itself when the Team's Sentry connection read it. */
  sentry?: IssueSentry;
  /** The files themselves, for trackers that host their own copy
   *  (Azure DevOps attachments). Destinations that link fall back to `links`. */
  files?: TicketFiles;
  /** A made-up report sent from Settings to try a destination. Webhooks say
   *  so in the payload, so an automation can tell it from a real one. */
  test?: true;
}

/** One step the user took, as `tellfix issue view` lists them. */
export interface TicketStep {
  at: number;
  text: string;
}

export interface TicketLinks {
  dashboard: string;
  screenshot?: string;
  crop?: string;
  replay?: string;
  /** The voice note. Without a transcript it is the only place a spoken
   *  report's words are, so the ticket links it. */
  audio?: string;
  /** The screen recording. Its screenshot is the recording's last frame. */
  video?: string;
}

export interface TicketFiles {
  screenshot?: TicketFile;
  crop?: TicketFile;
  audio?: TicketFile;
  video?: TicketFile;
}

/** One stored file, read only when a destination asks for it. */
export interface TicketFile {
  name: string;
  contentType: string;
  load(): Promise<Uint8Array>;
}

export interface RenderedTicket {
  title: string;
  body: string;
}

/** The HTML form, for trackers whose rich text is HTML (Azure DevOps). */
export interface RenderedHtmlTicket {
  title: string;
  body: string;
  /** Page, browser, viewport and locale on their own (screen, app, device,
   *  network and locale for a report from an app), for a "system info" field. */
  environment: string;
}

export interface SlackPlainText {
  type: "plain_text";
  text: string;
  emoji?: boolean;
}

export interface SlackSelectOption {
  text: SlackPlainText;
  value: string;
}

export type SlackActionElement =
  | {
      type: "static_select";
      action_id: string;
      placeholder: SlackPlainText;
      options: SlackSelectOption[];
      initial_option?: SlackSelectOption;
    }
  | {
      type: "button";
      action_id: string;
      text: SlackPlainText;
      url: string;
      style?: "primary" | "danger";
    };

export interface SlackRenderOptions {
  /** Include interactive Status/Priority select menus and primary Open in Tellfix button. */
  interactiveActions?: boolean;
  /** Always include the compact triage summary context line even when triage fields are omitted. */
  triageSummary?: boolean;
}

/** One Block Kit block, as `renderTicketBlocks()` writes them. */
export type SlackBlock =
  | { type: "header"; text: { type: "plain_text"; text: string } }
  | { type: "section"; text: SlackMrkdwn }
  | { type: "section"; fields: SlackMrkdwn[] }
  | { type: "image"; image_url: string; alt_text: string }
  | { type: "context"; elements: SlackMrkdwn[] }
  | { type: "actions"; block_id?: string; elements: SlackActionElement[] };

/** `verbatim`: Slack formats what is written and follows the links this
 *  package writes, but reads nothing into the words themselves. Without it an
 *  end-user who types `@channel` notifies the customer's whole channel. */
export interface SlackMrkdwn {
  type: "mrkdwn";
  text: string;
  verbatim: true;
}

/** The Slack form: Block Kit blocks, and the `text` a notification and a
 *  screen reader get in their place. */
export interface RenderedSlackTicket {
  text: string;
  blocks: SlackBlock[];
}

/** A document in Atlassian Document Format: what Jira takes for rich text
 *  (an issue's Description and Environment). */
export interface AdfDoc {
  type: "doc";
  version: 1;
  content: AdfNode[];
}

/** The nodes `renderTicketAdf()` writes: paragraphs, headings, bullet lists,
 *  code blocks, and text that may be bold, code or a link. */
export type AdfNode =
  | { type: "paragraph"; content?: AdfInline[] }
  | { type: "heading"; attrs: { level: 1 | 2 | 3 | 4 | 5 | 6 }; content: AdfInline[] }
  | { type: "bulletList"; content: AdfListItem[] }
  | { type: "codeBlock"; content?: AdfText[] };

interface AdfListItem {
  type: "listItem";
  content: AdfNode[];
}

type AdfInline = AdfText | { type: "hardBreak" };

interface AdfText {
  type: "text";
  /** Never empty: Jira refuses an empty text node. */
  text: string;
  marks?: AdfMark[];
}

type AdfMark = { type: "strong" } | { type: "code" } | { type: "link"; attrs: { href: string } };

/** The Jira form: the summary, the Description, and page, browser, viewport
 *  and locale on their own for the Environment field. */
export interface RenderedAdfTicket {
  title: string;
  description: AdfDoc;
  environment: AdfDoc;
}

/** Files the tracker holds its own copy of, by the name it was attached
 *  under. Each is named where its public link would be, and never linked. */
export type AdfRenderOptions = Partial<Record<keyof TicketFiles, string>>;

/** A `TextRun`: text Teams shows as it is, never as Markdown. */
interface AdaptiveTextRun {
  type: "TextRun";
  text: string;
  weight?: "Bolder";
  size?: "Small" | "Medium" | "Large";
  isSubtle?: boolean;
  fontType?: "Monospace";
  selectAction?: AdaptiveOpenUrl;
}

interface AdaptiveOpenUrl {
  type: "Action.OpenUrl";
  title?: string;
  url: string;
}

type AdaptiveElement =
  | { type: "RichTextBlock"; inlines: AdaptiveTextRun[]; spacing?: "None" | "Small" | "Medium"; separator?: boolean }
  | { type: "Image"; url: string; altText: string; size: "Auto"; selectAction?: AdaptiveOpenUrl };

export interface AdaptiveCard {
  type: "AdaptiveCard";
  $schema: "http://adaptivecards.io/schemas/adaptive-card.json";
  version: "1.4";
  body: AdaptiveElement[];
  actions: AdaptiveOpenUrl[];
  msteams: { width: "Full" };
}

interface TeamsMessage {
  type: "message";
  attachments: Array<{
    contentType: "application/vnd.microsoft.card.adaptive";
    contentUrl: null;
    content: AdaptiveCard;
  }>;
}

export interface DiscordEmbed {
  title: string;
  /** Where the title links: the report in Tellfix. */
  url?: string;
  description?: string;
  color: number;
  fields: Array<{ name: string; value: string; inline?: boolean }>;
  image?: { url: string };
  footer: { text: string };
  timestamp?: string;
}

/** The tracker's own copies of the files, by where each one is now. Each
 *  replaces the public link everywhere it appears, so an uploaded file is
 *  never also linked publicly. */
export type UploadedFiles = Partial<Record<keyof TicketFiles, string>>;

/** What `renderTicketHtml()` takes: the uploaded copies of the files. */
export type HtmlRenderOptions = UploadedFiles;

const TITLE_MAX = 72;

const IMPORTANCE_LABEL: Record<Importance, string> = {
  nice: "Nice to have",
  important: "Important",
  critical: "Blocking them",
};
/** What a report is, as a tracker's own field shows it: "Bug" or "Feature request". */
export function kindLabel(kind: IssueKind | undefined): string {
  return kind === "feature" ? "Feature request" : "Bug";
}

/** A feature request's importance, as the ticket words it. */
export function importanceLabel(importance: Importance): string {
  return IMPORTANCE_LABEL[importance];
}

const CONSOLE_ERRORS_MAX = 20;
/** Failed requests a ticket lists; the rest, and every request that went
 *  fine, are in Tellfix. */
const FAILED_REQUESTS_MAX = 10;
/** Steps a ticket lists: the last ones, nearest the bug. The rest are in Tellfix. */
const TICKET_STEPS_MAX = 10;
/** Stack lines a ticket shows: enough for the frames that crashed. */
const TICKET_STACK_MAX = 10;
/** The widget keeps 10; a host could send more. */
const SLOW_INTERACTIONS_MAX = 10;

/** Title and Markdown body, shared by every ticket-shaped destination. With
 *  `uploaded`, the tracker's own copies of the files in place of the public
 *  links (Shortcut), as `renderTicketHtml()` does. */
export function renderTicket(ticket: Ticket, uploaded: UploadedFiles = {}): RenderedTicket {
  return { title: titleFor(ticket), body: markdownBody(contentOf(withUploaded(ticket, uploaded))) };
}

/** The same ticket as HTML. Every value from the report is escaped. */
export function renderTicketHtml(ticket: Ticket, options: HtmlRenderOptions = {}): RenderedHtmlTicket {
  const content = contentOf(withUploaded(ticket, options));
  return {
    title: titleFor(ticket),
    body: htmlBody(content),
    environment: htmlTable(content.details.filter(([label]) => ENVIRONMENT.has(label))),
  };
}

/**
 * The same ticket in Atlassian Document Format. Every value from the report
 * is a text node of its own, so nothing in it is read as markup, and only web
 * links become links. A file in `attached` is named rather than linked.
 */
export function renderTicketAdf(ticket: Ticket, attached: AdfRenderOptions = {}): RenderedAdfTicket {
  const links: TicketLinks = { ...ticket.links };
  for (const key of FILE_KEYS) if (attached[key]) delete links[key];
  const content = contentOf({ ...ticket, links });
  return {
    title: titleFor(ticket),
    description: adfDoc(adfBody(content, attached)),
    environment: adfDoc([adfDetails(content.details.filter(([label]) => ENVIRONMENT.has(label)))]),
  };
}

/**
 * The same ticket as a Slack message. Everything from the report is escaped
 * and marked verbatim, so an end-user's words can't mention `@channel` or
 * anyone else, and cut to what Block Kit takes: the rest is one click away in
 * Tellfix. Send `text` without `link_names`, which would undo that for it.
 */
export function renderTicketBlocks(ticket: Ticket, options?: SlackRenderOptions): RenderedSlackTicket {
  const title = titleFor(ticket);
  return {
    text: escapeSlack(title),
    blocks: slackBlocks(title, contentOf(ticket), ticket.links.dashboard, ticket, options),
  };
}

/**
 * The same ticket as a Microsoft Teams Adaptive Card. Everything from the
 * report is a `TextRun`, which Teams shows as it is: no Markdown, so an
 * end-user's words can't make a link, a heading or a mention. The card is cut
 * until the whole message is under the 28 KB Teams takes.
 */
export function renderTicketAdaptiveCard(ticket: Ticket): AdaptiveCard {
  const title = titleFor(ticket);
  const content = contentOf(ticket);
  for (const budget of TEAMS_BUDGETS) {
    const card = adaptiveCard(title, content, ticket.links.dashboard, budget);
    if (teamsMessageBytes(card) <= TEAMS_MESSAGE_MAX) return card;
  }
  // Still too big: a report with hundreds of host fields of many-byte text.
  // The title and the links, and the rest is in Tellfix.
  const none = { shown: [], total: 0 };
  const bare = {
    ...content,
    text: undefined,
    transcript: undefined,
    details: [],
    consoleErrors: { ...none, app: content.consoleErrors.app },
    failedRequests: none,
  };
  return adaptiveCard(title, bare, ticket.links.dashboard, TEAMS_SMALLEST);
}

/** The message a Workflows webhook takes: one Adaptive Card attachment. */
export function teamsMessage(card: AdaptiveCard): TeamsMessage {
  return {
    type: "message",
    attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", contentUrl: null, content: card }],
  };
}

/**
 * The same ticket as one Discord embed. Everything from the report has its
 * Markdown escaped, so an end-user's words can't make a link or a heading,
 * and the message must be sent with `allowed_mentions: { parse: [] }` so no
 * `@everyone` or `<@id>` pings anyone. Cut to Discord's embed limits.
 */
export function renderTicketDiscordEmbed(ticket: Ticket): DiscordEmbed {
  return discordEmbed(titleFor(ticket), contentOf(ticket), ticket);
}

// What a ticket says, before it is written as Markdown, HTML or Slack blocks.
// A change to the wording goes here, once, for every format.

interface Cell {
  text: string;
  href?: string;
  code?: boolean;
}

type Row = [label: string, value: Cell];

interface Content {
  image?: { url: string; alt: string };
  text?: string;
  transcript?: string;
  /** The voice note, linked where its words would go when there's no transcript. */
  audio?: string;
  video?: string;
  details: Row[];
  /** An app's are its recent error log lines, not a browser console's. */
  consoleErrors: { shown: string[]; total: number; app: boolean };
  /** The requests that went wrong, as one line each (`POST /api/pay → 500`):
   *  often the bug itself. */
  failedRequests: { shown: string[]; total: number };
  /** An app's crash: its stack's first lines. The rest is in Tellfix. */
  stack?: { label: string; lines: string[] };
  /** The last steps before the report, as timeline lines. */
  steps: { shown: string[]; total: number; dashboard: string };
  /** The clicks and key presses the page was slow to answer, one line each:
   *  the evidence for "it froze when I clicked". */
  slowInteractions: { shown: string[]; total: number };
  /** The error Sentry recorded: what threw, then the app's own frames. */
  sentryEvent?: { title: string; where?: string; frames: string[] };
  links: Array<{ label: string; url: string }>;
}

const FILE_KEYS = ["screenshot", "crop", "audio", "video"] as const satisfies ReadonlyArray<keyof TicketFiles>;

/** The ticket with each uploaded file's link in place of its public one. */
function withUploaded(ticket: Ticket, uploaded: UploadedFiles): Ticket {
  const links = { ...ticket.links };
  for (const key of FILE_KEYS) {
    const url = uploaded[key];
    if (url) links[key] = url;
  }
  return { ...ticket, links };
}

const ENVIRONMENT = new Set(["Page", "Viewport", "Browser", "Screen", "App", "Device", "Network", "Locale"]);

function titleFor(t: Ticket): string {
  const spoken = firstLine(t.text) ?? firstLine(t.transcript);
  if (spoken) return truncate(spoken, TITLE_MAX);
  // Nothing said: a crash names itself.
  if (t.crash) return truncate(`${crashKindLabel(t.crash.kind).split(" ")[0]}: ${crashHeadline(t.crash)}`, TITLE_MAX);
  const page = placeName(t.metadata);
  if (!page) return t.kind === "feature" ? "Feature request" : "Feedback";
  const lead = t.kind === "feature" ? "Feature request from" : "Feedback on";
  return truncate(`${lead} ${page}`, TITLE_MAX);
}

function contentOf(t: Ticket): Content {
  const transcript = t.transcript?.trim() || undefined;
  const imageUrl = t.links.crop ?? t.links.screenshot;
  return {
    image: imageUrl ? { url: imageUrl, alt: t.links.crop ? "Highlighted region" : "Screenshot" } : undefined,
    text: t.text?.trim() || undefined,
    transcript,
    audio: transcript ? undefined : t.links.audio,
    video: t.links.video,
    details: detailRows(t),
    consoleErrors: {
      shown: t.metadata.consoleErrors.slice(0, CONSOLE_ERRORS_MAX),
      total: t.metadata.consoleErrors.length,
      app: isAppReport(t.metadata),
    },
    failedRequests: failedRequestsOf(t.metadata),
    stack: stackOf(t.crash),
    steps: stepsOf(t),
    slowInteractions: slowInteractionsOf(t),
    sentryEvent: sentryEventOf(t.sentry),
    links: footerLinks(t),
  };
}

function stackOf(crash: CrashSummary | undefined): Content["stack"] {
  if (!crash?.stackHead) return undefined;
  const lines = crash.stackHead.split("\n").slice(0, TICKET_STACK_MAX);
  const label =
    lines.length < crash.stackLines ? `Stack (first ${lines.length} of ${crash.stackLines} lines)` : "Stack";
  return { label, lines };
}

function stepsOf(t: Ticket): Content["steps"] {
  const steps = t.steps ?? [];
  return {
    shown: timelineLines(steps.slice(-TICKET_STEPS_MAX)),
    total: steps.length,
    dashboard: t.links.dashboard,
  };
}

function stepsLabel({ shown, total }: Content["steps"]): string {
  return shown.length < total ? `Last ${shown.length} of ${total} steps` : `Steps (${total})`;
}

function sentryEventLines(event: NonNullable<Content["sentryEvent"]>): string[] {
  return [event.title, ...(event.where ? [event.where] : []), ...event.frames.map((f) => `  ${f}`)];
}

function sentryEventOf(sentry: IssueSentry | undefined): Content["sentryEvent"] {
  const event = sentry?.event;
  if (!event) return undefined;
  const where = [event.culprit, event.release && `release ${event.release}`, event.environment]
    .filter(Boolean)
    .join(" · ");
  return { title: event.title, ...(where && { where }), frames: event.frames.map(frameLine) };
}

function failedRequestsOf(m: CapturedMetadata): Content["failedRequests"] {
  const failed = failedRequests(m);
  return { shown: failed.slice(0, FAILED_REQUESTS_MAX).map((r) => requestLine(r, m.url)), total: failed.length };
}

/** Newest first, said against the time of the report. */
function slowInteractionsOf(t: Ticket): Content["slowInteractions"] {
  const slow = [...(t.metadata.slowInteractions ?? [])].reverse();
  const reportedAt = Date.parse(t.createdAt);
  const at = Number.isNaN(reportedAt) ? undefined : reportedAt;
  return {
    shown: slow.slice(0, SLOW_INTERACTIONS_MAX).map((s) => upperFirst(slowInteractionLine(s, at))),
    total: slow.length,
  };
}

function slowInteractionsLabel({ total }: Content["slowInteractions"]): string {
  return `${total} slow interaction${total === 1 ? "" : "s"}`;
}

function upperFirst(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function failedRequestsLabel({ total }: Content["failedRequests"]): string {
  return `${total} failed request${total === 1 ? "" : "s"}`;
}

function detailRows(t: Ticket): Row[] {
  const m = t.metadata;
  const selector = t.region?.selector ?? m.selector;
  const component = componentText(t.region?.component ?? m.component);
  const rows: Row[] = [];
  if (t.kind === "feature") {
    rows.push(["Type", { text: "Feature request" }]);
    if (t.importance) rows.push(["Importance", { text: IMPORTANCE_LABEL[t.importance] }]);
  }
  // Page, viewport and browser; or for an app, its screen, app and device.
  // An app's deep link can't be opened from a tracker, so it is written out
  // beside the screen's name instead. A page's address that isn't a web link
  // stays its name alone (safeHref).
  const app = isAppReport(m);
  for (const { label, text, href } of environmentRows(m)) {
    if (href === undefined) rows.push([label, { text }]);
    else if (app && !isWebUrl(href)) rows.push([label, { text: href === text ? text : `${text} (${href})` }]);
    else rows.push([label, { text, href }]);
  }
  if (t.crash) {
    const c = t.crash;
    rows.push([
      "Crashed",
      {
        text: `${crashKindLabel(c.kind).split(" ")[0]}: ${crashHeadline(c)}, ${agoText(c.at)} before the report, in ${c.appVersion} (${c.build})`,
      },
    ]);
  }
  rows.push(["User", { text: reporter(m.identity) }]);
  const phone = m.identity?.phone?.trim();
  if (phone) rows.push(["Phone", { text: phone }]);
  if (m.reviewLink) rows.push(["Review link", { text: m.reviewLink.name }]);
  if (selector) rows.push(["Element", { text: selector, code: true }]);
  if (component) rows.push(["Component", { text: component, code: true }]);
  // Linked when the Sentry organization is known; the id alone otherwise,
  // which Sentry's search finds.
  for (const row of t.sentry ? sentryRows(t.sentry) : []) {
    rows.push([row.label, row.url ? { text: row.id, href: row.url } : { text: row.id, code: true }]);
  }
  // The host app's own details, as it labelled them.
  for (const field of m.fields ?? []) {
    if (field.value.trim()) rows.push([field.label, { text: field.value }]);
  }
  rows.push(["Reported", { text: t.createdAt }]);
  return rows;
}

function footerLinks(t: Ticket): Content["links"] {
  const links = [{ label: "Open in Tellfix", url: t.links.dashboard }];
  if (t.links.replay) links.push({ label: "Session replay", url: t.links.replay });
  if (t.links.screenshot && t.links.crop) links.push({ label: "Full screenshot", url: t.links.screenshot });
  if (t.links.audio && t.transcript?.trim()) links.push({ label: "Voice note", url: t.links.audio });
  return links;
}

/** "Ana Lima <ana@acme.co>", or the first part known of name, email, phone and
 *  id, the same order the dashboard uses. Blank parts, empty
 *  or only spaces, count as unknown: the schema accepts them, and they would
 *  leave the cell blank. */
function reporter(identity: Identity | undefined): string {
  const name = identity?.name?.trim();
  const email = identity?.email?.trim();
  const phone = identity?.phone?.trim();
  const id = identity?.id?.trim();
  if (name && email) return `${name} <${email}>`;
  return name || email || phone || id || "anonymous";
}

function consoleErrorsLabel({ total, app }: Content["consoleErrors"]): string {
  if (app) return `Recent logs (${total})`;
  return `${total} console error${total === 1 ? "" : "s"}`;
}

// Markdown

function markdownBody(c: Content): string {
  const parts: string[] = [];
  if (c.image) parts.push(`![${c.image.alt}](${c.image.url})`);
  if (c.text) parts.push(c.text);
  if (c.transcript) parts.push(`**Voice note**\n\n${quote(c.transcript)}`);
  else if (c.audio) parts.push(`**Voice note**\n\n[Listen to the voice note](${c.audio})`);
  if (c.video) parts.push(`**Screen recording**\n\n[Watch the recording](${c.video})`);
  parts.push(["| | |", "|---|---|", ...c.details.map(([k, v]) => `| ${cell(k)} | ${markdownCell(v)} |`)].join("\n"));
  if (c.stack) parts.push(markdownBlock(c.stack.label, c.stack.lines, true));
  if (c.sentryEvent) parts.push(markdownSentryEvent(c.sentryEvent));
  if (c.failedRequests.total > 0) parts.push(markdownFailedRequests(c.failedRequests));
  if (c.consoleErrors.total > 0) parts.push(markdownConsoleErrors(c.consoleErrors));
  if (c.steps.total > 0) {
    const rest =
      c.steps.shown.length < c.steps.total ? [`[All ${c.steps.total} steps in Tellfix](${c.steps.dashboard})`] : [];
    parts.push([markdownBlock(stepsLabel(c.steps), c.steps.shown, true), ...rest].join("\n\n"));
  }
  if (c.slowInteractions.total > 0) parts.push(markdownSlowInteractions(c.slowInteractions));
  parts.push(c.links.map((l) => `[${l.label}](${l.url})`).join(" · "));
  return `${parts.join("\n\n")}\n`;
}

function markdownCell(v: Cell): string {
  if (v.href) return `[${cell(v.text)}](${v.href})`;
  if (v.code) return `\`${cell(v.text)}\``;
  return cell(v.text);
}

/** Lines in a code block under a summary, folded or open. */
function markdownBlock(label: string, lines: string[], open: boolean): string {
  return [
    open ? "<details open>" : "<details>",
    `<summary>${label}</summary>`,
    "",
    "```",
    ...lines.map((line) => line.replace(/```/g, "``​`")),
    "```",
    "",
    "</details>",
  ].join("\n");
}

function markdownConsoleErrors(errors: Content["consoleErrors"]): string {
  const shown = errors.shown.map((e) => e.replace(/```/g, "``​`"));
  const more = errors.total - shown.length;
  return [
    "<details>",
    `<summary>${consoleErrorsLabel(errors)}</summary>`,
    "",
    "```",
    ...shown,
    ...(more > 0 ? [`… and ${more} more`] : []),
    "```",
    "",
    "</details>",
  ].join("\n");
}

/** Folded like the console errors: evidence, seldom the bug on its own. */
function markdownSlowInteractions(slow: Content["slowInteractions"]): string {
  const more = slow.total - slow.shown.length;
  return [
    "<details>",
    `<summary>${slowInteractionsLabel(slow)}</summary>`,
    "",
    "```",
    ...slow.shown.map((line) => line.replace(/```/g, "``​`")),
    ...(more > 0 ? [`… and ${more} more`] : []),
    "```",
    "",
    "</details>",
  ].join("\n");
}

/** Open, not folded like the console errors: a failed request is often the
 *  bug itself, and there are seldom many. */
function markdownFailedRequests(failed: Content["failedRequests"]): string {
  const more = failed.total - failed.shown.length;
  return [
    "<details open>",
    `<summary>${failedRequestsLabel(failed)}</summary>`,
    "",
    "```",
    ...failed.shown.map((line) => line.replace(/```/g, "``​`")),
    ...(more > 0 ? [`… and ${more} more`] : []),
    "```",
    "",
    "</details>",
  ].join("\n");
}

/** Open: the exception and the frames are where a fix starts. */
function markdownSentryEvent(event: NonNullable<Content["sentryEvent"]>): string {
  return [
    "<details open>",
    "<summary>Sentry event</summary>",
    "",
    "```",
    ...sentryEventLines(event).map((line) => line.replace(/```/g, "``​`")),
    "```",
    "",
    "</details>",
  ].join("\n");
}

function quote(s: string): string {
  return s
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
}

function cell(s: string): string {
  // A run of whitespace with a line break in it becomes one space.
  return s.replace(/\|/g, "\\|").replace(/\s+/g, (ws) => (ws.includes("\n") ? " " : ws));
}

// HTML

function htmlBody(c: Content): string {
  const parts: string[] = [];
  if (c.image) {
    parts.push(`<p><img src="${escapeHtml(c.image.url)}" alt="${escapeHtml(c.image.alt)}" style="max-width:100%"></p>`);
  }
  if (c.text) parts.push(paragraphs(c.text));
  if (c.transcript) {
    parts.push(`<p><strong>Voice note</strong></p>\n<blockquote>${lines(c.transcript)}</blockquote>`);
  } else if (c.audio) {
    parts.push(`<p><strong>Voice note</strong></p>\n<p>${link(c.audio, "Listen to the voice note")}</p>`);
  }
  if (c.video) parts.push(`<p><strong>Screen recording</strong></p>\n<p>${link(c.video, "Watch the recording")}</p>`);
  parts.push(htmlTable(c.details));
  if (c.stack) {
    parts.push(
      `<p><strong>${escapeHtml(c.stack.label)}</strong></p>\n<pre>${escapeHtml(c.stack.lines.join("\n"))}</pre>`,
    );
  }
  if (c.sentryEvent) {
    const text = sentryEventLines(c.sentryEvent).join("\n");
    parts.push(`<p><strong>Sentry event</strong></p>\n<pre>${escapeHtml(text)}</pre>`);
  }
  if (c.failedRequests.total > 0) {
    const more = c.failedRequests.total - c.failedRequests.shown.length;
    const text = [...c.failedRequests.shown, ...(more > 0 ? [`… and ${more} more`] : [])].join("\n");
    parts.push(`<p><strong>${failedRequestsLabel(c.failedRequests)}</strong></p>\n<pre>${escapeHtml(text)}</pre>`);
  }
  if (c.consoleErrors.total > 0) {
    const more = c.consoleErrors.total - c.consoleErrors.shown.length;
    const text = [...c.consoleErrors.shown, ...(more > 0 ? [`… and ${more} more`] : [])].join("\n");
    parts.push(`<p><strong>${consoleErrorsLabel(c.consoleErrors)}</strong></p>\n<pre>${escapeHtml(text)}</pre>`);
  }
  if (c.steps.total > 0) {
    const rest =
      c.steps.shown.length < c.steps.total
        ? `\n<p>${link(c.steps.dashboard, `All ${c.steps.total} steps in Tellfix`)}</p>`
        : "";
    parts.push(
      `<p><strong>${escapeHtml(stepsLabel(c.steps))}</strong></p>\n<pre>${escapeHtml(c.steps.shown.join("\n"))}</pre>${rest}`,
    );
  }
  if (c.slowInteractions.total > 0) {
    const more = c.slowInteractions.total - c.slowInteractions.shown.length;
    const text = [...c.slowInteractions.shown, ...(more > 0 ? [`… and ${more} more`] : [])].join("\n");
    parts.push(`<p><strong>${slowInteractionsLabel(c.slowInteractions)}</strong></p>\n<pre>${escapeHtml(text)}</pre>`);
  }
  parts.push(`<p>${c.links.map((l) => link(l.url, l.label)).join(" · ")}</p>`);
  return `${parts.join("\n")}\n`;
}

function htmlTable(rows: Row[]): string {
  const body = rows.map(([k, v]) => `<tr><th align="left">${escapeHtml(k)}</th><td>${htmlCell(v)}</td></tr>`).join("");
  return `<table>${body}</table>`;
}

function htmlCell(v: Cell): string {
  if (v.href) return link(v.href, v.text);
  if (v.code) return `<code>${escapeHtml(v.text)}</code>`;
  return escapeHtml(v.text);
}

function link(href: string, text: string): string {
  return `<a href="${escapeHtml(safeHref(href))}">${escapeHtml(text)}</a>`;
}

/** Only web links: a host-supplied page URL must not become `javascript:`. */
function safeHref(href: string): string {
  return /^https?:\/\//i.test(href) ? href : "#";
}

function paragraphs(s: string): string {
  return s
    .split(/\n\s*\n/)
    .map((p) => `<p>${lines(p.trim())}</p>`)
    .join("\n");
}

function lines(s: string): string {
  return s.split("\n").map(escapeHtml).join("<br>");
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Atlassian Document Format

/** Jira's own limit on a text field's length, which a Description's ADF
 *  counts against as JSON. Long console output is cut to stay under it. */
const ADF_CODE_MAX = 8000;

function adfBody(c: Content, attached: AdfRenderOptions): AdfNode[] {
  const nodes: AdfNode[] = [];
  const images = (["crop", "screenshot"] as const).flatMap((k) => (attached[k] ? [attached[k]] : []));
  if (images.length > 0) {
    const names: AdfInline[] = [adfText(images.length > 1 ? "Screenshots attached: " : "Screenshot attached: ")];
    images.forEach((name, i) => {
      if (i > 0) names.push(adfText(", "));
      names.push(adfText(name, [{ type: "code" }]));
    });
    nodes.push(adfParagraph(names));
  }
  // A file that wasn't attached keeps its link.
  if (c.image) nodes.push(adfParagraph([adfLink(c.image.url, c.image.alt)]));
  if (c.text) nodes.push(...adfParagraphs(c.text));
  if (c.transcript) nodes.push(adfHeading("Voice note"), ...adfParagraphs(c.transcript));
  else if (c.audio) nodes.push(adfHeading("Voice note"), adfParagraph([adfLink(c.audio, "Listen to the voice note")]));
  else if (attached.audio) nodes.push(adfHeading("Voice note"), adfParagraph([adfText(`Attached: ${attached.audio}`)]));
  if (c.video) nodes.push(adfHeading("Screen recording"), adfParagraph([adfLink(c.video, "Watch the recording")]));
  else if (attached.video)
    nodes.push(adfHeading("Screen recording"), adfParagraph([adfText(`Attached: ${attached.video}`)]));
  nodes.push(adfHeading("Details"), adfDetails(c.details));
  if (c.stack) nodes.push(adfHeading(c.stack.label), adfCode(c.stack.lines.join("\n")));
  if (c.sentryEvent) nodes.push(adfHeading("Sentry event"), adfCode(sentryEventLines(c.sentryEvent).join("\n")));
  if (c.failedRequests.total > 0) {
    const more = c.failedRequests.total - c.failedRequests.shown.length;
    nodes.push(
      adfHeading(failedRequestsLabel(c.failedRequests)),
      adfCode([...c.failedRequests.shown, ...(more > 0 ? [`… and ${more} more`] : [])].join("\n")),
    );
  }
  if (c.consoleErrors.total > 0) {
    const more = c.consoleErrors.total - c.consoleErrors.shown.length;
    nodes.push(
      adfHeading(consoleErrorsLabel(c.consoleErrors)),
      adfCode([...c.consoleErrors.shown, ...(more > 0 ? [`… and ${more} more`] : [])].join("\n")),
    );
  }
  if (c.steps.total > 0) {
    nodes.push(adfHeading(stepsLabel(c.steps)), adfCode(c.steps.shown.join("\n")));
    if (c.steps.shown.length < c.steps.total) {
      nodes.push(adfParagraph([adfLink(c.steps.dashboard, `All ${c.steps.total} steps in Tellfix`)]));
    }
  }
  const footer: AdfInline[] = [];
  for (const l of c.links) {
    if (footer.length > 0) footer.push(adfText(" · "));
    footer.push(adfLink(l.url, l.label));
  }
  nodes.push(adfParagraph(footer));
  return nodes;
}

function adfDoc(content: AdfNode[]): AdfDoc {
  return { type: "doc", version: 1, content };
}

/** One bullet per row: the label in bold, then its value. */
function adfDetails(rows: Row[]): AdfNode {
  return {
    type: "bulletList",
    content: rows.map(([label, value]) => ({
      type: "listItem",
      content: [adfParagraph([adfText(`${label}: `, [{ type: "strong" }]), adfCell(value)])],
    })),
  };
}

function adfCell(v: Cell): AdfInline {
  const text = v.text.replace(/\s+/g, " ").trim() || "-";
  if (v.href) return adfLink(v.href, text);
  return adfText(text, v.code ? [{ type: "code" }] : undefined);
}

function adfHeading(text: string): AdfNode {
  return { type: "heading", attrs: { level: 3 }, content: [adfText(text)] };
}

function adfParagraph(content: AdfInline[]): AdfNode {
  const kept = content.filter((n) => n.type !== "text" || n.text.length > 0);
  return kept.length > 0 ? { type: "paragraph", content: kept } : { type: "paragraph" };
}

/** Blank lines part paragraphs; a single line break stays one. */
function adfParagraphs(s: string): AdfNode[] {
  return s
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const inline: AdfInline[] = [];
      p.split("\n").forEach((line, i) => {
        if (i > 0) inline.push({ type: "hardBreak" });
        if (line) inline.push(adfText(line));
      });
      return adfParagraph(inline);
    });
}

function adfCode(text: string): AdfNode {
  const cut = text.length > ADF_CODE_MAX ? `${text.slice(0, ADF_CODE_MAX - 1)}…` : text;
  return cut ? { type: "codeBlock", content: [adfText(cut)] } : { type: "codeBlock" };
}

function adfText(text: string, marks?: AdfMark[]): AdfText {
  return marks && marks.length > 0 ? { type: "text", text, marks } : { type: "text", text };
}

/** A link only to a web address: anything else is its text alone. */
function adfLink(href: string, text: string): AdfText {
  const label = text || href;
  return isWebUrl(href) ? adfText(label, [{ type: "link", attrs: { href } }]) : adfText(label);
}

// Asana rich text

/**
 * The same ticket as Asana rich text, for a task's `html_notes`: Asana takes
 * a small set of tags (https://developers.asana.com/docs/rich-text) in one
 * `<body>`, as well-formed XML, and turns literal line breaks into lines;
 * there is no `<p>`, `<br>` or `<img src>`. So the details are a list, not a
 * table, and the screenshot is shown only once it is one of the task's own
 * attachments (`imageGid`, its gid), else linked. Every value from the
 * report is escaped, and characters XML can't hold are dropped.
 */
export function renderTicketAsana(
  ticket: Ticket,
  options: { uploaded?: UploadedFiles; imageGid?: string } = {},
): RenderedTicket {
  const c = contentOf(withUploaded(ticket, options.uploaded ?? {}));
  const parts: string[] = [];
  if (options.imageGid) parts.push(`<img data-asana-gid="${xml(options.imageGid)}"/>`);
  else if (c.image) parts.push(asanaLink(c.image.url, c.image.alt));
  if (c.text) parts.push(xml(truncate(c.text, ASANA_TEXT_MAX)));
  if (c.transcript)
    parts.push(`<strong>Voice note</strong>\n<blockquote>${xml(truncate(c.transcript, ASANA_TEXT_MAX))}</blockquote>`);
  else if (c.audio) parts.push(`<strong>Voice note</strong>\n${asanaLink(c.audio, "Listen to the voice note")}`);
  if (c.video) parts.push(`<strong>Screen recording</strong>\n${asanaLink(c.video, "Watch the recording")}`);
  parts.push(`<ul>${c.details.map(([k, v]) => `<li><strong>${xml(k)}:</strong> ${asanaCell(v)}</li>`).join("")}</ul>`);
  if (c.stack) parts.push(`<strong>${xml(c.stack.label)}</strong>\n<pre>${xml(c.stack.lines.join("\n"))}</pre>`);
  if (c.sentryEvent)
    parts.push(`<strong>Sentry event</strong>\n<pre>${xml(sentryEventLines(c.sentryEvent).join("\n"))}</pre>`);
  if (c.failedRequests.total > 0) {
    const more = c.failedRequests.total - c.failedRequests.shown.length;
    const text = [...c.failedRequests.shown, ...(more > 0 ? [`… and ${more} more`] : [])].join("\n");
    parts.push(`<strong>${failedRequestsLabel(c.failedRequests)}</strong>\n<pre>${xml(text)}</pre>`);
  }
  if (c.consoleErrors.total > 0) {
    const more = c.consoleErrors.total - c.consoleErrors.shown.length;
    const text = [...c.consoleErrors.shown, ...(more > 0 ? [`… and ${more} more`] : [])].join("\n");
    parts.push(`<strong>${consoleErrorsLabel(c.consoleErrors)}</strong>\n<pre>${xml(text)}</pre>`);
  }
  if (c.steps.total > 0) {
    const rest =
      c.steps.shown.length < c.steps.total
        ? `\n${asanaLink(c.steps.dashboard, `All ${c.steps.total} steps in Tellfix`)}`
        : "";
    parts.push(`<strong>${xml(stepsLabel(c.steps))}</strong>\n<pre>${xml(c.steps.shown.join("\n"))}</pre>${rest}`);
  }
  parts.push(c.links.map((l) => asanaLink(l.url, l.label)).join(" · "));
  return { title: titleFor(ticket), body: `<body>${parts.join("\n\n")}</body>` };
}

/** What a report's own words may take of a task's description. */
const ASANA_TEXT_MAX = 20_000;

function asanaCell(v: Cell): string {
  if (v.href) return asanaLink(v.href, v.text);
  if (v.code) return `<code>${xml(v.text)}</code>`;
  return xml(v.text);
}

/** A link, or its text alone for anything but a web link. */
function asanaLink(href: string, text: string): string {
  if (!/^https?:\/\//i.test(href)) return xml(text);
  return `<a href="${xml(href)}">${xml(text)}</a>`;
}

/** Escaped for XML, without the characters XML 1.0 can't hold: control
 *  characters, and half an emoji (a lone surrogate, which a cut can leave). */
function xml(s: string): string {
  return escapeHtml(
    s
      // eslint-disable-next-line no-control-regex -- these are exactly the control characters XML 1.0 forbids
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
      .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, ""),
  );
}

// Notion blocks

/** One rich text item, as Notion's API takes it. */
export interface NotionRichText {
  type: "text";
  text: { content: string; link?: { url: string } };
  annotations?: { bold?: boolean; code?: boolean };
}

/** The block types `renderTicketNotion()` writes. */
export type NotionBlock =
  | { object: "block"; type: "paragraph"; paragraph: { rich_text: NotionRichText[] } }
  | { object: "block"; type: "heading_3"; heading_3: { rich_text: NotionRichText[] } }
  | { object: "block"; type: "quote"; quote: { rich_text: NotionRichText[] } }
  | { object: "block"; type: "bulleted_list_item"; bulleted_list_item: { rich_text: NotionRichText[] } }
  | { object: "block"; type: "code"; code: { rich_text: NotionRichText[]; language: "plain text" } }
  | {
      object: "block";
      type: "image";
      image: { type: "file_upload"; file_upload: { id: string } } | { type: "external"; external: { url: string } };
    };

export interface RenderedNotionTicket {
  title: string;
  /** The page's body, in order. A request takes 100 at most: send the rest after. */
  blocks: NotionBlock[];
}

/** Notion's limits: characters in one rich text item and in a link, rich
 *  text items in one block. https://developers.notion.com/reference/request-limits */
const NOTION_TEXT_MAX = 2000;
const NOTION_URL_MAX = 2000;
const NOTION_RICH_TEXT_ITEMS = 100;
/** What a report's own words may take of the page, as Asana's description. */
const NOTION_WORDS_MAX = 20_000;

/**
 * The same ticket as Notion blocks, for a page's body. The screenshot (or
 * the crop) is an image block: Notion's own copy when it went up first
 * (`imageUpload`, a file upload's id), else the public link. Text is cut
 * into rich text items Notion takes, links are web links only, and the
 * details are a bulleted list.
 */
export function renderTicketNotion(
  ticket: Ticket,
  options: { uploaded?: UploadedFiles; imageUpload?: string } = {},
): RenderedNotionTicket {
  const c = contentOf(withUploaded(ticket, options.uploaded ?? {}));
  const blocks: NotionBlock[] = [];
  if (options.imageUpload) {
    blocks.push({
      object: "block",
      type: "image",
      image: { type: "file_upload", file_upload: { id: options.imageUpload } },
    });
  } else if (c.image && isWebUrl(c.image.url) && c.image.url.length <= NOTION_URL_MAX) {
    blocks.push({ object: "block", type: "image", image: { type: "external", external: { url: c.image.url } } });
  }
  if (c.text) {
    for (const p of truncate(c.text, NOTION_WORDS_MAX).split(/\n\s*\n/)) {
      if (p.trim()) blocks.push(notionBlock("paragraph", notionText(p.trim())));
    }
  }
  if (c.transcript) {
    blocks.push(
      notionBlock("heading_3", notionText("Voice note")),
      notionBlock("quote", notionText(truncate(c.transcript, NOTION_WORDS_MAX))),
    );
  } else if (c.audio) {
    blocks.push(
      notionBlock("heading_3", notionText("Voice note")),
      notionBlock("paragraph", [notionLink(c.audio, "Listen to the voice note")]),
    );
  }
  if (c.video) {
    blocks.push(
      notionBlock("heading_3", notionText("Screen recording")),
      notionBlock("paragraph", [notionLink(c.video, "Watch the recording")]),
    );
  }
  blocks.push(notionBlock("heading_3", notionText("Details")));
  for (const [label, value] of c.details) {
    const cellText = value.href
      ? [notionLink(value.href, value.text)]
      : notionText(value.text, value.code ? { code: true } : undefined);
    const name: NotionRichText = { type: "text", text: { content: `${label}: ` }, annotations: { bold: true } };
    blocks.push(notionBlock("bulleted_list_item", [name, ...cellText].slice(0, NOTION_RICH_TEXT_ITEMS)));
  }
  if (c.stack) blocks.push(notionBlock("heading_3", notionText(c.stack.label)), notionCode(c.stack.lines.join("\n")));
  if (c.sentryEvent) {
    blocks.push(
      notionBlock("heading_3", notionText("Sentry event")),
      notionCode(sentryEventLines(c.sentryEvent).join("\n")),
    );
  }
  if (c.failedRequests.total > 0) {
    const more = c.failedRequests.total - c.failedRequests.shown.length;
    blocks.push(
      notionBlock("heading_3", notionText(failedRequestsLabel(c.failedRequests))),
      notionCode([...c.failedRequests.shown, ...(more > 0 ? [`… and ${more} more`] : [])].join("\n")),
    );
  }
  if (c.consoleErrors.total > 0) {
    const more = c.consoleErrors.total - c.consoleErrors.shown.length;
    blocks.push(
      notionBlock("heading_3", notionText(consoleErrorsLabel(c.consoleErrors))),
      notionCode([...c.consoleErrors.shown, ...(more > 0 ? [`… and ${more} more`] : [])].join("\n")),
    );
  }
  if (c.steps.total > 0) {
    blocks.push(notionBlock("heading_3", notionText(stepsLabel(c.steps))), notionCode(c.steps.shown.join("\n")));
    if (c.steps.shown.length < c.steps.total) {
      blocks.push(notionBlock("paragraph", [notionLink(c.steps.dashboard, `All ${c.steps.total} steps in Tellfix`)]));
    }
  }
  const footer: NotionRichText[] = [];
  for (const l of c.links) {
    if (footer.length > 0) footer.push({ type: "text", text: { content: " · " } });
    footer.push(notionLink(l.url, l.label));
  }
  blocks.push(notionBlock("paragraph", footer));
  return { title: notionClean(titleFor(ticket)), blocks };
}

/** Without control characters other than tab and line breaks, and without
 *  half an emoji (a lone surrogate, which a cut can leave): Notion refuses
 *  both. */
function notionClean(raw: string): string {
  return (
    raw
      // eslint-disable-next-line no-control-regex -- control characters other than tab and line breaks
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
      .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
  );
}

/** At most `max` characters, never between the two halves of a surrogate pair. */
function notionCut(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, /[\uD800-\uDBFF]/.test(s.charAt(max - 1)) ? max - 1 : max);
}

function notionBlock(
  type: "paragraph" | "heading_3" | "quote" | "bulleted_list_item",
  richText: NotionRichText[],
): NotionBlock {
  return { object: "block", type, [type]: { rich_text: richText } } as NotionBlock;
}

function notionCode(text: string): NotionBlock {
  return { object: "block", type: "code", code: { rich_text: notionText(text), language: "plain text" } };
}

/** Text as rich text items of at most 2000 characters each, and at most 100
 *  of them; what doesn't fit is cut. Characters Notion can't hold are dropped. */
function notionText(raw: string, annotations?: NotionRichText["annotations"]): NotionRichText[] {
  const s = notionClean(raw);
  const items: NotionRichText[] = [];
  let at = 0;
  while (at < s.length && items.length < NOTION_RICH_TEXT_ITEMS) {
    const content = notionCut(s.slice(at), NOTION_TEXT_MAX);
    items.push({ type: "text", text: { content }, ...(annotations && { annotations }) });
    at += content.length;
  }
  return items.length > 0 ? items : [{ type: "text", text: { content: "" } }];
}

/** A link, or its text alone for anything but a web link Notion will take. */
function notionLink(href: string, text: string): NotionRichText {
  const content = notionCut(notionClean(text), NOTION_TEXT_MAX);
  if (!isWebUrl(href) || href.length > NOTION_URL_MAX) return { type: "text", text: { content } };
  return { type: "text", text: { content, link: { url: href } } };
}

// monday.com updates

/**
 * The same ticket as the body of a monday.com update, the item's first
 * comment: items have no description field. monday stores an update's body
 * as HTML but documents no list of the tags it keeps, so this uses only the
 * plainest (`p`, `br`, `strong`, `a`, `ul`, `li`): no table, no `img`, no
 * `pre`. The files go to the update itself (`add_file_to_update`), at its
 * bottom, so the files in `attached` are named as attached there in place
 * of their public links; any other file keeps its link. Every value from the
 * report is escaped, and links are web links only.
 */
export function renderTicketMonday(
  ticket: Ticket,
  options: { attached?: ReadonlyArray<keyof TicketFiles> } = {},
): RenderedTicket {
  const c = contentOf(ticket);
  // The public links of the files the update holds: each is named, not linked.
  const attached = new Set(
    FILE_KEYS.filter((k) => options.attached?.includes(k)).flatMap((k) => ticket.links[k] ?? []),
  );
  const a = (href: string, text: string) =>
    attached.has(href) ? `${escapeHtml(text)} (attached below)` : mondayLink(href, text);
  const parts: string[] = [];
  if (c.image) {
    const shown = attached.has(c.image.url)
      ? "attached below"
      : mondayLink(c.image.url, `View the ${c.image.alt.toLowerCase()}`);
    parts.push(`<p><strong>${escapeHtml(c.image.alt)}:</strong> ${shown}</p>`);
  }
  if (c.text) parts.push(mondayParagraphs(truncate(c.text, MONDAY_TEXT_MAX)));
  if (c.transcript)
    parts.push(`<p><strong>Voice note</strong></p>\n${mondayParagraphs(truncate(c.transcript, MONDAY_TEXT_MAX))}`);
  else if (c.audio) parts.push(`<p><strong>Voice note:</strong> ${a(c.audio, "Listen to the voice note")}</p>`);
  if (c.video) parts.push(`<p><strong>Screen recording:</strong> ${a(c.video, "Watch the recording")}</p>`);
  parts.push(
    `<ul>${c.details.map(([k, v]) => `<li><strong>${escapeHtml(k)}:</strong> ${v.href ? mondayLink(v.href, v.text) : escapeHtml(v.text)}</li>`).join("")}</ul>`,
  );
  // No `pre` here, so a stack, a Sentry event and the steps are lists too, a line each.
  if (c.stack) parts.push(mondayList(c.stack.label, { shown: c.stack.lines, total: c.stack.lines.length }));
  if (c.sentryEvent) {
    const event = sentryEventLines(c.sentryEvent);
    parts.push(mondayList("Sentry event", { shown: event, total: event.length }));
  }
  if (c.failedRequests.total > 0) parts.push(mondayList(failedRequestsLabel(c.failedRequests), c.failedRequests));
  if (c.consoleErrors.total > 0) parts.push(mondayList(consoleErrorsLabel(c.consoleErrors), c.consoleErrors));
  if (c.steps.total > 0) {
    const rest =
      c.steps.shown.length < c.steps.total
        ? `\n<p>${mondayLink(c.steps.dashboard, `All ${c.steps.total} steps in Tellfix`)}</p>`
        : "";
    parts.push(`${mondayList(stepsLabel(c.steps), { shown: c.steps.shown, total: c.steps.shown.length })}${rest}`);
  }
  parts.push(`<p>${c.links.map((l) => a(l.url, l.label)).join(" · ")}</p>`);
  return { title: mondayClean(titleFor(ticket)), body: mondayClean(parts.join("\n")) };
}

/** Without control characters other than tab and line breaks, and without
 *  half an emoji (a lone surrogate, which a cut can leave). */
function mondayClean(raw: string): string {
  return (
    raw
      // eslint-disable-next-line no-control-regex -- control characters other than tab and line breaks
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
      .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
  );
}

/** What a report's own words may take of the update, as Asana's description. */
const MONDAY_TEXT_MAX = 20_000;

function mondayParagraphs(s: string): string {
  return s
    .split(/\n\s*\n/)
    .filter((p) => p.trim())
    .map((p) => `<p>${lines(p.trim())}</p>`)
    .join("\n");
}

function mondayList(label: string, items: { shown: string[]; total: number }): string {
  const more = items.total - items.shown.length;
  const rows = [...items.shown, ...(more > 0 ? [`… and ${more} more`] : [])];
  return `<p><strong>${escapeHtml(label)}</strong></p>\n<ul>${rows.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}</ul>`;
}

/** A link, or its text alone for anything but a web link. */
function mondayLink(href: string, text: string): string {
  if (!isWebUrl(href)) return escapeHtml(text);
  return `<a href="${escapeHtml(href)}">${escapeHtml(text)}</a>`;
}

// Basecamp rich text

/**
 * The same ticket as Basecamp rich text, for a to-do's `description`.
 * Basecamp keeps a set of HTML tags
 * (https://github.com/basecamp/bc3-api/blob/master/sections/rich_text.md)
 * and drops the rest; this uses `div`, `br`, `strong`, `a`, `ul`, `li`,
 * `blockquote` and `pre`, and `<bc-attachment>` for the screenshot once it
 * is uploaded (`imageSgid`, its `attachable_sgid`), else a link to it. Every
 * value from the report is escaped, and links are web links only.
 */
export function renderTicketBasecamp(ticket: Ticket, options: { imageSgid?: string } = {}): RenderedTicket {
  const c = contentOf(ticket);
  const parts: string[] = [];
  if (options.imageSgid && c.image) {
    parts.push(
      `<bc-attachment sgid="${escapeHtml(options.imageSgid)}" caption="${escapeHtml(c.image.alt)}"></bc-attachment>`,
    );
  } else if (c.image) {
    parts.push(`<div>${basecampLink(c.image.url, `View the ${c.image.alt.toLowerCase()}`)}</div>`);
  }
  if (c.text) parts.push(basecampParagraphs(truncate(c.text, BASECAMP_TEXT_MAX)));
  if (c.transcript) {
    parts.push(
      `<div><strong>Voice note</strong></div><blockquote>${lines(truncate(c.transcript, BASECAMP_TEXT_MAX))}</blockquote>`,
    );
  } else if (c.audio) {
    parts.push(`<div><strong>Voice note:</strong> ${basecampLink(c.audio, "Listen to the voice note")}</div>`);
  }
  if (c.video)
    parts.push(`<div><strong>Screen recording:</strong> ${basecampLink(c.video, "Watch the recording")}</div>`);
  parts.push(
    `<ul>${c.details
      .map(
        ([k, v]) =>
          `<li><strong>${escapeHtml(k)}:</strong> ${v.href ? basecampLink(v.href, v.text) : escapeHtml(v.text)}</li>`,
      )
      .join("")}</ul>`,
  );
  if (c.stack) parts.push(basecampPre(c.stack.label, { shown: c.stack.lines, total: c.stack.lines.length }));
  if (c.sentryEvent) {
    const event = sentryEventLines(c.sentryEvent);
    parts.push(basecampPre("Sentry event", { shown: event, total: event.length }));
  }
  if (c.failedRequests.total > 0) parts.push(basecampPre(failedRequestsLabel(c.failedRequests), c.failedRequests));
  if (c.consoleErrors.total > 0) parts.push(basecampPre(consoleErrorsLabel(c.consoleErrors), c.consoleErrors));
  if (c.steps.total > 0) {
    const rest =
      c.steps.shown.length < c.steps.total
        ? `<div>${basecampLink(c.steps.dashboard, `All ${c.steps.total} steps in Tellfix`)}</div>`
        : "";
    parts.push(`${basecampPre(stepsLabel(c.steps), { shown: c.steps.shown, total: c.steps.shown.length })}${rest}`);
  }
  parts.push(`<div>${c.links.map((l) => basecampLink(l.url, l.label)).join(" · ")}</div>`);
  return { title: basecampClean(titleFor(ticket)), body: basecampClean(parts.join("\n")) };
}

/** Without control characters other than tab and line breaks, and without
 *  half an emoji (a lone surrogate, which a cut at 72 or 20,000 characters
 *  can leave), as monday.com's are. */
const basecampClean = mondayClean;

/** What a report's own words may take of a to-do's description. */
const BASECAMP_TEXT_MAX = 20_000;

function basecampParagraphs(s: string): string {
  return s
    .split(/\n\s*\n/)
    .filter((p) => p.trim())
    .map((p) => `<div>${lines(p.trim())}</div>`)
    .join("<br>");
}

function basecampPre(label: string, items: { shown: string[]; total: number }): string {
  const more = items.total - items.shown.length;
  const text = [...items.shown, ...(more > 0 ? [`… and ${more} more`] : [])].join("\n");
  return `<div><strong>${escapeHtml(label)}</strong></div><pre>${escapeHtml(text)}</pre>`;
}

/** A link, or its text alone for anything but a web link. */
function basecampLink(href: string, text: string): string {
  if (!isWebUrl(href)) return escapeHtml(text);
  return `<a href="${escapeHtml(href)}">${escapeHtml(text)}</a>`;
}

// Wrike HTML

/**
 * The same ticket as the HTML Wrike keeps in a task's `description`
 * (https://developers.wrike.com/docs/special-syntax.md lists the tags a
 * description takes: line breaks, headings, bold, italic, links, lists and
 * tables; no paragraphs, `pre` or `blockquote`). So this uses only `br`,
 * `h3`, `strong`, `em`, `a` (with `rel="nofollow"`, as Wrike asks for links
 * out), `ul` and `li`; code and console output are escaped lines. Wrike
 * shows only a task's own attachments as images, and the screenshot is
 * attached once the task exists, so the description always links it too.
 * Every value from the report is escaped, and links are web links only.
 */
export function renderTicketWrike(ticket: Ticket): RenderedTicket {
  const c = contentOf(ticket);
  const parts: string[] = [];
  if (c.image)
    parts.push(
      `<strong>${escapeHtml(c.image.alt)}:</strong> ${wrikeLink(c.image.url, `View the ${c.image.alt.toLowerCase()}`)}`,
    );
  if (c.text) parts.push(wrikeParagraphs(truncate(c.text, WRIKE_TEXT_MAX)));
  if (c.transcript) {
    parts.push(`<h3>Voice note</h3><em>${lines(truncate(c.transcript, WRIKE_TEXT_MAX))}</em>`);
  } else if (c.audio) {
    parts.push(`<strong>Voice note:</strong> ${wrikeLink(c.audio, "Listen to the voice note")}`);
  }
  if (c.video) parts.push(`<strong>Screen recording:</strong> ${wrikeLink(c.video, "Watch the recording")}`);
  parts.push(
    `<ul>${c.details
      .map(
        ([k, v]) =>
          `<li><strong>${escapeHtml(k)}:</strong> ${v.href ? wrikeLink(v.href, v.text) : escapeHtml(v.text)}</li>`,
      )
      .join("")}</ul>`,
  );
  // No `pre` here, so a stack, a Sentry event and the steps are lists too, a line each.
  if (c.stack) parts.push(wrikeList(c.stack.label, { shown: c.stack.lines, total: c.stack.lines.length }));
  if (c.sentryEvent) {
    const event = sentryEventLines(c.sentryEvent);
    parts.push(wrikeList("Sentry event", { shown: event, total: event.length }));
  }
  if (c.failedRequests.total > 0) parts.push(wrikeList(failedRequestsLabel(c.failedRequests), c.failedRequests));
  if (c.consoleErrors.total > 0) parts.push(wrikeList(consoleErrorsLabel(c.consoleErrors), c.consoleErrors));
  if (c.steps.total > 0) {
    const rest =
      c.steps.shown.length < c.steps.total
        ? `<br>${wrikeLink(c.steps.dashboard, `All ${c.steps.total} steps in Tellfix`)}`
        : "";
    parts.push(`${wrikeList(stepsLabel(c.steps), { shown: c.steps.shown, total: c.steps.shown.length })}${rest}`);
  }
  parts.push(c.links.map((l) => wrikeLink(l.url, l.label)).join(" · "));
  return { title: wrikeClean(titleFor(ticket)), body: wrikeClean(parts.join("<br><br>")) };
}

/** Without control characters other than tab and line breaks, and without
 *  half an emoji (a lone surrogate, which a cut at 72 or 20,000 characters
 *  can leave), as monday.com's are. */
const wrikeClean = mondayClean;

/** What a report's own words may take of a task's description. */
const WRIKE_TEXT_MAX = 20_000;

function wrikeParagraphs(s: string): string {
  return s
    .split(/\n\s*\n/)
    .filter((p) => p.trim())
    .map((p) => lines(p.trim()))
    .join("<br><br>");
}

function wrikeList(label: string, items: { shown: string[]; total: number }): string {
  const more = items.total - items.shown.length;
  const rows = [...items.shown, ...(more > 0 ? [`… and ${more} more`] : [])];
  return `<h3>${escapeHtml(label)}</h3><ul>${rows.map((r) => `<li>${lines(r)}</li>`).join("")}</ul>`;
}

/** A link, or its text alone for anything but a web link. */
function wrikeLink(href: string, text: string): string {
  if (!isWebUrl(href)) return escapeHtml(text);
  return `<a href="${escapeHtml(href)}" rel="nofollow">${escapeHtml(text)}</a>`;
}

// Teamwork HTML

/**
 * The same ticket as the HTML a Teamwork task's description is kept in
 * (sent with `descriptionContentType: "HTML"`; Teamwork's editor writes and
 * shows plain HTML: paragraphs, line breaks, headings, bold, italic, links,
 * lists and preformatted text). This keeps to those: `p`, `br`, `h3`,
 * `strong`, `em`, `a`, `ul`, `li` and `pre`; no tables or inline images.
 * The screenshot is attached once the task exists, so the description links
 * it too, which is what the task has if the upload fails. Every value from
 * the report is escaped, and links are web links only.
 */
export function renderTicketTeamwork(ticket: Ticket): RenderedTicket {
  const c = contentOf(ticket);
  const parts: string[] = [];
  if (c.image)
    parts.push(
      `<p><strong>${escapeHtml(c.image.alt)}:</strong> ${teamworkLink(c.image.url, `View the ${c.image.alt.toLowerCase()}`)}</p>`,
    );
  if (c.text) parts.push(paragraphs(truncate(c.text, TEAMWORK_TEXT_MAX)));
  if (c.transcript) {
    parts.push(`<h3>Voice note</h3><p><em>${lines(truncate(c.transcript, TEAMWORK_TEXT_MAX))}</em></p>`);
  } else if (c.audio) {
    parts.push(`<p><strong>Voice note:</strong> ${teamworkLink(c.audio, "Listen to the voice note")}</p>`);
  }
  if (c.video) parts.push(`<p><strong>Screen recording:</strong> ${teamworkLink(c.video, "Watch the recording")}</p>`);
  parts.push(
    `<ul>${c.details
      .map(
        ([k, v]) =>
          `<li><strong>${escapeHtml(k)}:</strong> ${v.href ? teamworkLink(v.href, v.text) : escapeHtml(v.text)}</li>`,
      )
      .join("")}</ul>`,
  );
  if (c.stack) parts.push(teamworkPre(c.stack.label, { shown: c.stack.lines, total: c.stack.lines.length }));
  if (c.sentryEvent) {
    const event = sentryEventLines(c.sentryEvent);
    parts.push(teamworkPre("Sentry event", { shown: event, total: event.length }));
  }
  if (c.failedRequests.total > 0) parts.push(teamworkPre(failedRequestsLabel(c.failedRequests), c.failedRequests));
  if (c.consoleErrors.total > 0) parts.push(teamworkPre(consoleErrorsLabel(c.consoleErrors), c.consoleErrors));
  if (c.steps.total > 0) {
    const rest =
      c.steps.shown.length < c.steps.total
        ? `<p>${teamworkLink(c.steps.dashboard, `All ${c.steps.total} steps in Tellfix`)}</p>`
        : "";
    parts.push(`${teamworkPre(stepsLabel(c.steps), { shown: c.steps.shown, total: c.steps.shown.length })}${rest}`);
  }
  parts.push(`<p>${c.links.map((l) => teamworkLink(l.url, l.label)).join(" · ")}</p>`);
  return { title: teamworkClean(titleFor(ticket)), body: teamworkClean(parts.join("\n")) };
}

/** Without control characters other than tab and line breaks, and without
 *  half an emoji (a lone surrogate, which a cut at 72 or 20,000 characters
 *  can leave), as monday.com's are. */
const teamworkClean = mondayClean;

/** What a report's own words may take of a task's description. */
const TEAMWORK_TEXT_MAX = 20_000;

function teamworkPre(label: string, items: { shown: string[]; total: number }): string {
  const more = items.total - items.shown.length;
  const text = [...items.shown, ...(more > 0 ? [`… and ${more} more`] : [])].join("\n");
  return `<h3>${escapeHtml(label)}</h3><pre>${escapeHtml(text)}</pre>`;
}

/** A link, or its text alone for anything but a web link. */
function teamworkLink(href: string, text: string): string {
  if (!isWebUrl(href)) return escapeHtml(text);
  return `<a href="${escapeHtml(href)}" rel="noopener noreferrer">${escapeHtml(text)}</a>`;
}

// Slack blocks

/** Block Kit's limits: characters in a header, in a section's text and in
 *  one of its fields, fields in a section, characters in an image URL. */
const SLACK_HEADER_MAX = 150;
const SLACK_TEXT_MAX = 3000;
const SLACK_FIELD_MAX = 2000;
const SLACK_FIELDS_PER_SECTION = 10;
const SLACK_URL_MAX = 3000;
/** A message takes 50 blocks. A report through Tellfix has at most 4 of
 *  these (30 host fields); the cap is for a host that sends more. */
const SLACK_FIELD_SECTIONS_MAX = 40;
const SLACK_ERROR_PREVIEW_MAX = 200;

export const SLACK_ACTION_SET_STATUS = "tellfix_set_status";
export const SLACK_ACTION_SET_PRIORITY = "tellfix_set_priority";
export const SLACK_ACTION_OPEN_DASHBOARD = "tellfix_open_dashboard";

const SLACK_STATUS_LABELS: Record<IssueStatus, string> = {
  new: "New",
  open: "Open",
  in_progress: "In progress",
  resolved: "Resolved",
  closed: "Closed",
};

/** The dashboard's words for each (dashboard/src/lib/triage.ts). */
const SLACK_CLOSE_REASON_LABELS: Record<IssueCloseReason, string> = {
  wont_fix: "Won't fix",
  duplicate: "Duplicate",
  not_reproducible: "Can't reproduce",
  spam: "Spam",
};

const SLACK_PRIORITY_LABELS: Record<IssuePriority, string> = {
  none: "None",
  low: "Low",
  medium: "Medium",
  high: "High",
  urgent: "Urgent",
};

type SlackStatusPatch = Pick<IssueTriagePatch, "status" | "closeReason">;

/** What the Status menu offers. Closing needs a reason, so there is one
 *  "Closed" choice per reason, as `closed:<reason>`. */
const SLACK_STATUS_CHOICES: ReadonlyMap<string, SlackStatusPatch> = new Map<string, SlackStatusPatch>([
  ["new", { status: "new" }],
  ["open", { status: "open" }],
  ["in_progress", { status: "in_progress" }],
  ["resolved", { status: "resolved" }],
  ["closed:wont_fix", { status: "closed", closeReason: "wont_fix" }],
  ["closed:duplicate", { status: "closed", closeReason: "duplicate" }],
  ["closed:not_reproducible", { status: "closed", closeReason: "not_reproducible" }],
  ["closed:spam", { status: "closed", closeReason: "spam" }],
]);
const SLACK_PRIORITY_ORDER: readonly IssuePriority[] = ["none", "low", "medium", "high", "urgent"];

export function slackStatusLabel(status: IssueStatus, closeReason?: IssueCloseReason | null): string {
  const label = SLACK_STATUS_LABELS[status];
  return status === "closed" && closeReason ? `${label} (${SLACK_CLOSE_REASON_LABELS[closeReason]})` : label;
}

/** The triage change a picked Status option stands for; null for a value the
 *  menu doesn't offer. */
export function slackStatusPatch(value: string): SlackStatusPatch | null {
  return SLACK_STATUS_CHOICES.get(value) ?? null;
}

export function slackPriorityLabel(priority: IssuePriority): string {
  return SLACK_PRIORITY_LABELS[priority];
}

type SlackTriageFields = Pick<Ticket, "status" | "closeReason" | "priority" | "assigneeName">;

function slackPlainText(text: string): SlackPlainText {
  return { type: "plain_text", text };
}

function slackSelectOptions<T extends string>(values: readonly T[], labelOf: (v: T) => string): SlackSelectOption[] {
  return values.map((value) => ({ text: slackPlainText(labelOf(value)), value }));
}

function slackTriageSummary(ticket: SlackTriageFields): string {
  const status = slackStatusLabel(ticket.status ?? "new", ticket.closeReason);
  const priority = slackPriorityLabel(ticket.priority ?? "none");
  const assignee = ticket.assigneeName?.trim() || "Unassigned";
  return `Status: ${escapeSlack(status)} · Priority: ${escapeSlack(priority)} · Assignee: ${escapeSlack(assignee)}`;
}

function slackTriageActions(ticket: SlackTriageFields, dashboard: string): SlackBlock {
  const status: IssueStatus = ticket.status ?? "new";
  const priority: IssuePriority = ticket.priority ?? "none";
  const statusValue = status === "closed" ? `closed:${ticket.closeReason}` : status;
  const statusOptions = [...SLACK_STATUS_CHOICES].map(([value, patch]) => ({
    text: slackPlainText(slackStatusLabel(patch.status ?? "new", patch.closeReason)),
    value,
  }));
  const priorityOptions = slackSelectOptions(SLACK_PRIORITY_ORDER, slackPriorityLabel);
  const elements: SlackActionElement[] = [
    {
      type: "static_select",
      action_id: SLACK_ACTION_SET_STATUS,
      placeholder: slackPlainText("Status"),
      options: statusOptions,
      initial_option: statusOptions.find((o) => o.value === statusValue),
    },
    {
      type: "static_select",
      action_id: SLACK_ACTION_SET_PRIORITY,
      placeholder: slackPlainText("Priority"),
      options: priorityOptions,
      initial_option: priorityOptions.find((o) => o.value === priority),
    },
  ];
  if (isWebUrl(dashboard) && dashboard.length <= SLACK_URL_MAX) {
    elements.push({
      type: "button",
      action_id: SLACK_ACTION_OPEN_DASHBOARD,
      text: slackPlainText("Open in Tellfix"),
      url: dashboard,
      style: "primary",
    });
  }
  return { type: "actions", block_id: "tellfix_triage_actions", elements };
}

function slackBlocks(
  title: string,
  c: Content,
  dashboard: string,
  ticket?: SlackTriageFields,
  options?: SlackRenderOptions,
): SlackBlock[] {
  // Slack decodes the three entities in plain text too, so the title is escaped like the rest.
  const blocks: SlackBlock[] = [
    { type: "header", text: { type: "plain_text", text: slackCut(title, SLACK_HEADER_MAX) } },
  ];
  const section = (text: string) => blocks.push({ type: "section", text: mrkdwn(text) });

  // One line the header already says in full isn't said twice.
  const inHeader = c.text === title && escapeSlack(title).length <= SLACK_HEADER_MAX;
  if (c.text && !inHeader) section(slackLongText(c.text, dashboard, ""));
  if (c.transcript) section(slackLongText(c.transcript, dashboard, "*Voice note*\n", true));
  else if (c.audio) section(`*Voice note*\n${slackLinkWithin(c.audio, "Listen to the voice note", SLACK_URL_MAX)}`);
  if (c.video) section(`*Screen recording*\n${slackLinkWithin(c.video, "Watch the recording", SLACK_URL_MAX)}`);
  if (c.image && isWebUrl(c.image.url) && c.image.url.length <= SLACK_URL_MAX) {
    blocks.push({ type: "image", image_url: c.image.url, alt_text: c.image.alt });
  }

  const fields = c.details.slice(0, SLACK_FIELDS_PER_SECTION * SLACK_FIELD_SECTIONS_MAX).map(slackField);
  for (let i = 0; i < fields.length; i += SLACK_FIELDS_PER_SECTION) {
    blocks.push({ type: "section", fields: fields.slice(i, i + SLACK_FIELDS_PER_SECTION) });
  }

  const context = (text: string) => blocks.push({ type: "context", elements: [mrkdwn(text)] });
  if (c.stack?.lines[0]) {
    context(
      `*${escapeSlack(c.stack.label)}* · \`${slackCut(c.stack.lines[0].trim().replace(/`/g, "'"), SLACK_ERROR_PREVIEW_MAX)}\``,
    );
  }
  if (c.sentryEvent) context(slackSentryEvent(c.sentryEvent));
  if (c.failedRequests.total > 0) context(slackFailedRequests(c.failedRequests));
  if (c.consoleErrors.total > 0) context(slackConsoleErrors(c.consoleErrors));
  if (c.steps.total > 0) context(slackSteps(c.steps));
  if (c.slowInteractions.total > 0) context(slackSlowInteractions(c.slowInteractions));

  const hasTriage =
    options?.triageSummary === true ||
    options?.interactiveActions === true ||
    ticket?.status !== undefined ||
    ticket?.priority !== undefined ||
    ticket?.assigneeName !== undefined;
  if (hasTriage) {
    context(slackTriageSummary(ticket ?? {}));
  }
  if (options?.interactiveActions === true) {
    blocks.push(slackTriageActions(ticket ?? {}, dashboard));
  }

  context(slackFooter(c.links));
  return blocks;
}

/** The end-user's words under an optional heading, cut to a section with a
 *  link to the rest. Quoted after escaping: the `>` that starts a quote must
 *  stay one. */
function slackLongText(raw: string, dashboard: string, heading: string, quoted = false): string {
  const write = (escaped: string) => `${heading}${quoted ? slackQuote(escaped) : escaped}`;
  const whole = write(escapeSlack(raw));
  if (whole.length <= SLACK_TEXT_MAX) return whole;
  const rest = `\n${slackLinkWithin(dashboard, "Read the rest in Tellfix", SLACK_URL_MAX)}`;
  // Quoting adds to every line kept, so the cut is measured once quoted and
  // tried again shorter until it fits.
  const room = SLACK_TEXT_MAX - rest.length;
  let max = room - heading.length;
  for (;;) {
    const text = write(slackCut(raw, max));
    if (text.length <= room || max < 1) return `${text}${rest}`;
    max = Math.min(max - 1, Math.floor((max * room) / text.length));
  }
}

/** The links under a message, as many as fit in one context text. A link too
 *  long for it is its label alone. */
function slackFooter(links: Content["links"]): string {
  let footer = "";
  for (const l of links) {
    const next = `${footer ? `${footer} · ` : ""}${slackLinkWithin(l.url, l.label, SLACK_TEXT_MAX)}`;
    if (next.length > SLACK_TEXT_MAX) break;
    footer = next;
  }
  return footer;
}

function slackField([label, value]: Row): SlackMrkdwn {
  const heading = `*${escapeSlack(label)}*\n`;
  const room = SLACK_FIELD_MAX - heading.length;
  let text: string;
  if (value.href && isWebUrl(value.href)) text = slackLink(value.href, value.text);
  // A backtick would end the code span early.
  else if (value.code) text = `\`${slackCut(value.text.replace(/`/g, "'"), room - 2)}\``;
  else text = slackCut(value.text, room);
  // A link is never cut: half of one is not a link. Too long, it is its text.
  if (text.length > room) text = slackCut(value.text, room);
  return mrkdwn(`${heading}${text}`);
}

function mrkdwn(text: string): SlackMrkdwn {
  return { type: "mrkdwn", text, verbatim: true };
}

/** How many, and the first line of the first: enough to recognise the bug
 *  from the channel. The rest are in Tellfix. */
function slackConsoleErrors(errors: Content["consoleErrors"]): string {
  const first = firstLine(errors.shown[0]);
  const label = `*${consoleErrorsLabel(errors)}*`;
  if (!first) return label;
  return `${label} · \`${slackCut(first.replace(/`/g, "'"), SLACK_ERROR_PREVIEW_MAX)}\``;
}

/** How many: the steps themselves are a click away. */
function slackSteps(steps: Content["steps"]): string {
  const label = `*${steps.total} step${steps.total === 1 ? "" : "s"} before the report*`;
  return `${label} · ${slackLinkWithin(steps.dashboard, "See them in Tellfix", SLACK_URL_MAX)}`;
}

/** What threw, and the app's innermost frame: enough to see where from the
 *  channel. */
function slackSentryEvent(event: NonNullable<Content["sentryEvent"]>): string {
  const head = `*Sentry* · \`${slackCut(event.title.replace(/`/g, "'"), SLACK_ERROR_PREVIEW_MAX)}\``;
  const frame = event.frames[0];
  return frame ? `${head} · \`${slackCut(frame.replace(/`/g, "'"), SLACK_ERROR_PREVIEW_MAX)}\`` : head;
}

/** How many, and the first: enough to see what broke from the channel. */
function slackFailedRequests(failed: Content["failedRequests"]): string {
  const label = `*${failedRequestsLabel(failed)}*`;
  const first = failed.shown[0];
  if (!first) return label;
  return `${label} · \`${slackCut(first.replace(/`/g, "'"), SLACK_ERROR_PREVIEW_MAX)}\``;
}

/** How many, and the latest. */
function slackSlowInteractions(slow: Content["slowInteractions"]): string {
  const label = `*${slowInteractionsLabel(slow)}*`;
  const latest = slow.shown[0];
  if (!latest) return label;
  return `${label} · \`${slackCut(latest.replace(/`/g, "'"), SLACK_ERROR_PREVIEW_MAX)}\``;
}

function slackQuote(s: string): string {
  return s
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
}

/** `<url|label>`. Anything but a web link is its label alone. */
function slackLink(href: string, label: string): string {
  if (!isWebUrl(href)) return escapeSlack(label);
  const url = href.replace(/&/g, "&amp;").replace(/</g, "%3C").replace(/>/g, "%3E").replace(/\|/g, "%7C");
  return `<${url}|${escapeSlack(label)}>`;
}

/** A link no longer than `max`, else its label alone. */
function slackLinkWithin(href: string, label: string, max: number): string {
  const link = slackLink(href, label);
  return link.length <= max ? link : escapeSlack(label);
}

function isWebUrl(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

/** Slack's three control characters, in every kind of text. With `<` gone
 *  there is no `<!channel>`, `<@user>` or link left for Slack to act on. */
export function escapeSlack(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Escaped and at most `max` characters long, counted after escaping (which
 *  is what Slack counts), ending in an ellipsis when cut. Never cuts an
 *  entity in half: it is the raw text that is shortened. */
function slackCut(raw: string, max: number): string {
  return cutEscaped(raw, max, escapeSlack);
}

/** `raw` escaped and at most `max` characters long, counted after escaping,
 *  ending in an ellipsis when cut. It is the raw text that is shortened, so
 *  an escape is never cut in half. */
function cutEscaped(raw: string, max: number, escape: (s: string) => string): string {
  if (max < 1) return "";
  let escaped = escape(raw);
  if (escaped.length <= max) return escaped;
  let keep = Math.min(raw.length, max - 1);
  for (;;) {
    // Not between the two halves of an emoji.
    const code = raw.charCodeAt(keep - 1);
    if (code >= 0xd800 && code <= 0xdbff) keep -= 1;
    escaped = escape(raw.slice(0, keep));
    if (escaped.length <= max - 1) return `${escaped.trimEnd()}…`;
    keep = Math.floor((keep * (max - 1)) / escaped.length);
  }
}

function firstLine(s: string | undefined): string | undefined {
  const line = s
    ?.split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  return line ? line.replace(/\s+/g, " ") : undefined;
}

/** Cut to `max` characters with an ellipsis, at the last whole word when one
 *  ends in the second half, so a title doesn't stop mid-word. */
function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  // The cut already ends a word when the next character is a space.
  const space = /\s/.test(s.charAt(max - 1)) ? cut.length : cut.search(/\s\S*$/);
  const kept = space >= max / 2 ? cut.slice(0, space) : cut;
  return `${trimHanging(kept)}…`;
}

/** Without the spaces and punctuation a cut leaves hanging. A loop rather than
 *  /[\s,;:]+$/, which backtracks quadratically on a long run of them. */
function trimHanging(s: string): string {
  let end = s.length;
  while (end > 0 && /[\s,;:]/.test(s.charAt(end - 1))) end--;
  return s.slice(0, end);
}

// Microsoft Teams

/** What Teams takes in one message is 28 KB; a little is kept back for the
 *  envelope Power Automate wraps around it. */
export const TEAMS_MESSAGE_MAX = 27 * 1024;

/** How much of each part a card shows, tried in turn until the message fits. */
interface TeamsBudget {
  /** Characters of the end-user's text, and of the transcript. */
  text: number;
  /** Lines of either. */
  lines: number;
  /** Characters of one detail's value. */
  value: number;
  rows: number;
  /** Lines of failed requests, and of console errors. */
  errors: number;
}

const TEAMS_SMALLEST: TeamsBudget = { text: 400, lines: 8, value: 80, rows: 10, errors: 1 };
const TEAMS_BUDGETS: readonly TeamsBudget[] = [
  { text: 4000, lines: 60, value: 500, rows: 40, errors: 5 },
  { text: 1500, lines: 25, value: 200, rows: 20, errors: 3 },
  TEAMS_SMALLEST,
];

const TEAMS_TITLE_MAX = 200;

function teamsMessageBytes(card: AdaptiveCard): number {
  return new TextEncoder().encode(JSON.stringify(teamsMessage(card))).length;
}

function adaptiveCard(title: string, c: Content, dashboard: string, b: TeamsBudget): AdaptiveCard {
  const body: AdaptiveElement[] = [
    richText([run(cutEscaped(title, TEAMS_TITLE_MAX, plain), { size: "Large", weight: "Bolder" })]),
  ];
  if (c.text && c.text !== title) body.push(...teamsLines(c.text, b, dashboard));
  if (c.transcript) {
    body.push(
      richText([run("Voice note", { weight: "Bolder" })], "Medium"),
      ...teamsLines(c.transcript, b, dashboard, { isSubtle: true }),
    );
  } else if (c.audio) {
    body.push(
      richText([run("Voice note ", { weight: "Bolder" }), linkRun("Listen to the voice note", c.audio)], "Medium"),
    );
  }
  if (c.video) {
    body.push(
      richText([run("Screen recording ", { weight: "Bolder" }), linkRun("Watch the recording", c.video)], "Medium"),
    );
  }
  if (c.image && isWebUrl(c.image.url)) {
    body.push({
      type: "Image",
      url: c.image.url,
      altText: c.image.alt,
      size: "Auto",
      selectAction: openUrl(c.image.url),
    });
  }
  c.details.slice(0, b.rows).forEach(([label, value], i) => {
    const text = cutEscaped(value.text, b.value, plain);
    const shown =
      value.href && isWebUrl(value.href)
        ? linkRun(text, value.href)
        : run(text, value.code ? { fontType: "Monospace" } : {});
    body.push({
      type: "RichTextBlock",
      inlines: [run(`${label}: `, { weight: "Bolder" }), shown],
      // A line between what was said and the details.
      ...(i === 0 ? { spacing: "Medium", separator: true } : { spacing: "None" }),
    });
  });
  const errorLines = (label: string, shown: string[], total: number) => {
    body.push(richText([run(label, { weight: "Bolder", size: "Small" })], "Medium"));
    for (const line of shown.slice(0, b.errors)) {
      body.push(richText([run(cutEscaped(line, b.value, plain), { fontType: "Monospace", size: "Small" })], "None"));
    }
    const more = total - Math.min(shown.length, b.errors);
    if (more > 0) body.push(richText([run(`… and ${more} more`, { size: "Small", isSubtle: true })], "None"));
  };
  if (c.stack) errorLines(c.stack.label, c.stack.lines, c.stack.lines.length);
  if (c.sentryEvent) {
    const lines = sentryEventLines(c.sentryEvent);
    errorLines("Sentry event", lines, lines.length);
  }
  if (c.failedRequests.total > 0) {
    errorLines(failedRequestsLabel(c.failedRequests), c.failedRequests.shown, c.failedRequests.total);
  }
  if (c.consoleErrors.total > 0) {
    errorLines(consoleErrorsLabel(c.consoleErrors), c.consoleErrors.shown, c.consoleErrors.total);
  }
  // The links as text too, for a client that leaves out the buttons.
  const links = c.links.filter((l) => isWebUrl(l.url));
  body.push(
    richText(
      links.flatMap((l, i) => [...(i > 0 ? [run(" · ", { isSubtle: true })] : []), linkRun(l.label, l.url)]),
      "Medium",
    ),
  );
  return {
    type: "AdaptiveCard",
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    version: "1.4",
    body,
    actions: links.map((l) => ({ ...openUrl(l.url), title: l.label })),
    msteams: { width: "Full" },
  };
}

/** The end-user's words, a block per line (a `TextRun` keeps no line
 *  breaks), cut to the budget with a link to the rest. */
function teamsLines(
  raw: string,
  b: TeamsBudget,
  dashboard: string,
  style: Omit<AdaptiveTextRun, "type" | "text"> = {},
): AdaptiveElement[] {
  const text = cutEscaped(raw, b.text, plain);
  const all = text.split("\n");
  const kept = all.slice(0, b.lines);
  const out: AdaptiveElement[] = [];
  let gap = true;
  for (const line of kept) {
    if (!line.trim()) {
      gap = true;
      continue;
    }
    out.push(richText([run(line, style)], gap ? "Medium" : "None"));
    gap = false;
  }
  if (text !== raw || kept.length < all.length) {
    out.push(richText([linkRun("Read the rest in Tellfix", dashboard)], "Small"));
  }
  return out;
}

function richText(inlines: AdaptiveTextRun[], spacing?: "None" | "Small" | "Medium"): AdaptiveElement {
  return { type: "RichTextBlock", inlines, ...(spacing && { spacing }) };
}

function run(text: string, style: Omit<AdaptiveTextRun, "type" | "text"> = {}): AdaptiveTextRun {
  return { type: "TextRun", text, ...style };
}

/** A run that opens `href`, or its text alone when it isn't a web link. */
function linkRun(text: string, href: string): AdaptiveTextRun {
  return isWebUrl(href) ? run(text, { selectAction: openUrl(href) }) : run(text);
}

function openUrl(url: string): AdaptiveOpenUrl {
  return { type: "Action.OpenUrl", url };
}

function plain(s: string): string {
  return s;
}

// Discord

/** Discord's embed limits: characters in a title, a description, a field's
 *  name and value, a footer, and in all of them together; fields per embed. */
const DISCORD_TITLE_MAX = 256;
const DISCORD_DESCRIPTION_MAX = 4096;
const DISCORD_FIELD_NAME_MAX = 256;
const DISCORD_FIELD_VALUE_MAX = 1024;
const DISCORD_FIELDS_MAX = 25;
export const DISCORD_EMBED_TOTAL_MAX = 6000;
/** Kept for the description when the fields would take everything. */
const DISCORD_DESCRIPTION_MIN = 600;
/** A value this short sits beside others rather than on a line of its own. */
const DISCORD_INLINE_MAX = 40;
const DISCORD_URL_MAX = 2000;
const DISCORD_BUG_COLOR = 0xe5484d;
const DISCORD_FEATURE_COLOR = 0x3e63dd;

function discordEmbed(title: string, c: Content, t: Ticket): DiscordEmbed {
  const footer = { text: "Tellfix" };
  const extras: DiscordEmbed["fields"] = [];
  if (c.stack) extras.push(discordCodeField(c.stack.label, { shown: c.stack.lines, total: c.stack.lines.length }));
  if (c.sentryEvent) {
    const lines = sentryEventLines(c.sentryEvent);
    extras.push(discordCodeField("Sentry event", { shown: lines, total: lines.length }));
  }
  if (c.failedRequests.total > 0)
    extras.push(discordCodeField(failedRequestsLabel(c.failedRequests), c.failedRequests));
  if (c.consoleErrors.total > 0) extras.push(discordCodeField(consoleErrorsLabel(c.consoleErrors), c.consoleErrors));
  const links = discordLinks(c.links);
  if (links) extras.push({ name: "Links", value: links });

  const details = c.details.slice(0, DISCORD_FIELDS_MAX - extras.length).map(discordField);
  const shortTitle = cutEscaped(title, DISCORD_TITLE_MAX, escapeDiscord);
  const size = (fields: DiscordEmbed["fields"]) =>
    shortTitle.length + footer.text.length + fields.reduce((n, f) => n + f.name.length + f.value.length, 0);
  // Fields past what fits beside a readable description are dropped, the
  // host's own details (which come last but one) first.
  while (details.length > 0 && size([...details, ...extras]) > DISCORD_EMBED_TOTAL_MAX - DISCORD_DESCRIPTION_MIN) {
    details.splice(details.length > 1 ? -2 : -1, 1);
  }
  const fields = [...details, ...extras];
  const room = Math.min(DISCORD_DESCRIPTION_MAX, DISCORD_EMBED_TOTAL_MAX - size(fields));
  const description = discordDescription(title, c, t.links.dashboard, room);

  return {
    title: shortTitle,
    ...(isWebUrl(t.links.dashboard) && t.links.dashboard.length <= DISCORD_URL_MAX && { url: t.links.dashboard }),
    ...(description && { description }),
    color: t.kind === "feature" ? DISCORD_FEATURE_COLOR : DISCORD_BUG_COLOR,
    fields,
    ...(c.image && isWebUrl(c.image.url) && c.image.url.length <= DISCORD_URL_MAX && { image: { url: c.image.url } }),
    footer,
    ...(isIsoDate(t.createdAt) && { timestamp: t.createdAt }),
  };
}

/** The text, the voice note and the recording, in `room` characters. The
 *  end-user's words are cut first, with a link to the rest. */
function discordDescription(title: string, c: Content, dashboard: string, room: number): string {
  const tail: string[] = [];
  if (!c.transcript && c.audio) tail.push(`**Voice note**\n${discordLink(c.audio, "Listen to the voice note")}`);
  if (c.video) tail.push(`**Screen recording**\n${discordLink(c.video, "Watch the recording")}`);
  const said: Array<{ raw: string; heading: string; quoted: boolean }> = [];
  if (c.text && c.text !== title) said.push({ raw: c.text, heading: "", quoted: false });
  if (c.transcript) said.push({ raw: c.transcript, heading: "**Voice note**\n", quoted: true });

  const sep = "\n\n";
  const fixed = tail.join(sep);
  const write = (s: { raw: string; heading: string; quoted: boolean }, max: number) => {
    const escaped = cutEscaped(s.raw, max, escapeDiscord);
    return `${s.heading}${s.quoted ? discordQuote(escaped) : escaped}`;
  };
  const whole = [...said.map((s) => write(s, Infinity)), fixed].filter(Boolean).join(sep);
  if (whole.length <= room) return whole;

  const rest = discordLink(dashboard, "Read the rest in Tellfix");
  // What is left for the words once the rest is said, shared out evenly and
  // tried again shorter until it fits.
  let max = Math.floor((room - fixed.length - rest.length - sep.length * (said.length + 1)) / Math.max(said.length, 1));
  for (;;) {
    const words = max;
    const text = [...said.map((s) => write(s, words)), rest, fixed].filter(Boolean).join(sep);
    if (text.length <= room) return text;
    if (max < 1) return cutEscaped(fixed, room, plain);
    max = Math.min(max - 1, Math.floor((max * room) / text.length));
  }
}

function discordField([label, value]: Row): DiscordEmbed["fields"][number] {
  const name = cutEscaped(label, DISCORD_FIELD_NAME_MAX, escapeDiscord) || "-";
  let text: string;
  if (value.href && isWebUrl(value.href)) text = discordLink(value.href, value.text);
  // A backtick would end the code span early.
  else if (value.code) text = `\`${cutEscaped(value.text.replace(/`/g, "'"), DISCORD_FIELD_VALUE_MAX - 2, plain)}\``;
  else text = cutEscaped(value.text, DISCORD_FIELD_VALUE_MAX, escapeDiscord);
  // A link is never cut: half of one is not a link. Too long, it is its text.
  if (text.length > DISCORD_FIELD_VALUE_MAX) text = cutEscaped(value.text, DISCORD_FIELD_VALUE_MAX, escapeDiscord);
  return { name, value: text || "-", inline: value.text.length <= DISCORD_INLINE_MAX };
}

/** Lines in a code block, which Discord reads nothing into: as many as fit. */
function discordCodeField(label: string, list: { shown: string[]; total: number }): DiscordEmbed["fields"][number] {
  const open = "```\n";
  const close = "\n```";
  const lines: string[] = [];
  let used = open.length + close.length;
  for (const raw of list.shown) {
    const line = cutEscaped(raw.replace(/```/g, "``\u200b`"), 300, plain);
    const more = `\n… and ${list.total - lines.length - 1} more`;
    if (used + line.length + 1 + more.length > DISCORD_FIELD_VALUE_MAX) break;
    lines.push(line);
    used += line.length + 1;
  }
  const more = list.total - lines.length;
  if (more > 0) lines.push(`… and ${more} more`);
  return { name: label, value: `${open}${lines.join("\n")}${close}` };
}

/** The links under a report, as many as fit in one field. */
function discordLinks(links: Content["links"]): string {
  let out = "";
  for (const l of links) {
    if (!isWebUrl(l.url) || l.url.length > DISCORD_URL_MAX) continue;
    const next = `${out ? `${out} · ` : ""}${discordLink(l.url, l.label)}`;
    if (next.length > DISCORD_FIELD_VALUE_MAX) break;
    out = next;
  }
  return out;
}

/** `[label](url)`. Anything but a web link is its label alone. */
function discordLink(href: string, label: string): string {
  if (!isWebUrl(href)) return escapeDiscord(label);
  const url = href.replace(/[()<> ]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
  return `[${escapeDiscord(label)}](${url})`;
}

function discordQuote(s: string): string {
  return s
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
}

/**
 * Discord's Markdown, made literal: emphasis, code, spoilers, quotes, masked
 * links (`[text](url)`), mentions (`<@id>`, which `allowed_mentions` also
 * stops from pinging) and, at the start of a line, headings and lists.
 */
function escapeDiscord(s: string): string {
  return s.replace(/[\\*_~`|<>[\]]/g, "\\$&").replace(/^(\s*)([#-])/gm, "$1\\$2");
}

function isIsoDate(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T/.test(s) && !Number.isNaN(Date.parse(s));
}
