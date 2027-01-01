import { parseAccept } from "hono/utils/accept";
import type { SharedIssue } from "@tellfix/shared";

import { randomBase64Url } from "../auth/tokens.ts";
import type { IssueShareRecord } from "../store/types.ts";

// Guest share links (packages/shared/src/shares.ts): token generation,
// validity checks, URL formatting, and plain-text Markdown rendering.
// Stores keep only the SHA-256 hash.

/** Every guest share token starts with this, so a leaked one is recognisable. */
const SHARE_TOKEN_PREFIX = "tfs_";

/** A new guest share token: the prefix and 256 random bits. */
export function newShareToken(): string {
  return `${SHARE_TOKEN_PREFIX}${randomBase64Url(32)}`;
}

/** Whether the share link works at `now`: not revoked, not expired. */
export function shareWorks(share: Pick<IssueShareRecord, "revokedAt" | "expiresAt">, now: Date): boolean {
  return share.revokedAt === null && (share.expiresAt === null || now < share.expiresAt);
}

/** The guest-facing dashboard URL for a share token. */
export function shareUrl(dashboardOrigin: string, token: string): string {
  return `${dashboardOrigin.replace(/\/$/, "")}/share/${token}`;
}

/** The files a guest may load from a shared report, one URL each. */
const SHARED_FILE_KINDS = ["screenshot", "crop", "video", "audio", "session", "events", "crash"] as const;
export type SharedFileKind = (typeof SHARED_FILE_KINDS)[number];

export function isSharedFileKind(value: string): value is SharedFileKind {
  return (SHARED_FILE_KINDS as readonly string[]).includes(value);
}

/** Where a guest loads one of a shared report's files: behind the share's own
 *  token, so it stops working the moment the share does (unlike `/f/` links,
 *  which work for as long as the report is in the plan's history). */
export function sharedFileUrl(publicUrl: string, token: string, kind: SharedFileKind): string {
  return `${publicUrl.replace(/\/$/, "")}/api/shared/${encodeURIComponent(token)}/files/${kind}`;
}

export function sharedAttachmentUrl(publicUrl: string, token: string, attachmentId: string): string {
  return `${publicUrl.replace(/\/$/, "")}/api/shared/${encodeURIComponent(token)}/files/attachments/${encodeURIComponent(attachmentId)}`;
}

/** Whether a guest request asked for the plain-text Markdown representation
 *  (via `?format=markdown`, `?format=md`, or `Accept: text/markdown`). */
export function wantsMarkdown(formatParam: string | undefined, acceptHeader: string | undefined): boolean {
  const fmt = formatParam?.trim().toLowerCase();
  if (fmt === "markdown" || fmt === "md") return true;
  if (fmt === "json") return false;
  if (!acceptHeader) return false;
  // Hono orders media types by descending quality and preserves ties.
  const preferred = parseAccept(acceptHeader.toLowerCase()).find(
    ({ type, q }) => q > 0 && (type === "text/markdown" || type === "application/json"),
  );
  return preferred?.type === "text/markdown";
}

function sharedTitle(issue: SharedIssue): string {
  const raw =
    issue.text?.trim() ||
    issue.audio?.transcript?.trim() ||
    issue.video?.transcript?.trim() ||
    issue.metadata.title?.trim() ||
    issue.metadata.url?.trim() ||
    (issue.kind === "feature" ? "Feature request" : "Bug report");
  const singleLine = raw.replace(/\s+/g, " ");
  return singleLine.length > 140 ? `${singleLine.slice(0, 139)}…` : singleLine;
}

/** Renders an already-redacted `SharedIssue` as plain-text Markdown so
 *  external coding agents without MCP authentication can read it directly. */
export function formatSharedIssueMarkdown(issue: SharedIssue): string {
  const m = issue.metadata;
  const lines: string[] = [`# ${sharedTitle(issue)}`, ""];

  const meta: [string, string | undefined][] = [
    ["Project", issue.projectName],
    ["Report ID", issue.id],
    ["Kind", issue.kind === "feature" ? "Feature request" : "Bug report"],
    ["Status", issue.closeReason ? `${issue.status} (${issue.closeReason})` : issue.status],
    ["Priority", issue.priority],
    ["Importance", issue.importance],
    ["Created", issue.createdAt],
    ["URL", m.url || undefined],
    ["Page title", m.title || undefined],
    ["Viewport", m.viewport ? `${m.viewport.width}x${m.viewport.height} (@${m.devicePixelRatio}x)` : undefined],
    ["User agent", m.userAgent || undefined],
    ["Language", m.language || undefined],
    ["Timezone", m.timezone || undefined],
  ];

  if (m.app) {
    meta.push(["App", `${m.app.version} (${m.app.build})`]);
  }
  if (m.device) {
    meta.push(["Device", [m.device.model, m.device.osName, m.device.osVersion].filter(Boolean).join(" · ")]);
  }
  if (m.component) {
    const stack = m.component.stack.join(" > ");
    const loc = m.component.source ? ` (${m.component.source.file}:${m.component.source.line})` : "";
    if (stack) meta.push(["Component", `${stack}${loc}`]);
  }
  if (m.identity) {
    const who = [
      m.identity.name,
      m.identity.email && `<${m.identity.email}>`,
      m.identity.phone,
      m.identity.id && `id ${m.identity.id}`,
    ]
      .filter(Boolean)
      .join(" ");
    if (who) meta.push(["Reporter", who]);
  }
  if (m.reviewLink) {
    meta.push(["Review link", m.reviewLink.name]);
  }
  if (m.fields) {
    for (const field of m.fields) {
      meta.push([field.label, field.value]);
    }
  }

  for (const [label, value] of meta) {
    if (value) lines.push(`- **${label}:** ${value}`);
  }

  if (issue.text?.trim()) {
    lines.push("", "## Description", "", issue.text.trim());
  }

  if (issue.audio?.transcript?.trim()) {
    lines.push("", "## Voice Transcript", "", issue.audio.transcript.trim());
  }

  if (issue.video?.transcript?.trim()) {
    lines.push("", "## Recording Transcript", "", issue.video.transcript.trim());
  }

  if (m.consoleErrors.length > 0) {
    lines.push("", "## Console Errors", "");
    for (const err of m.consoleErrors) {
      lines.push(`- \`${err}\``);
    }
  }

  if (m.requests && m.requests.length > 0) {
    lines.push("", "## Recent Requests", "");
    for (const req of m.requests) {
      const status = req.status !== undefined ? ` -> ${req.status}` : "";
      const dur = req.ms !== undefined ? ` (${req.ms}ms)` : "";
      lines.push(`- \`${req.method} ${req.url}\`${status}${dur}`);
      if (req.requestBody) lines.push(`  - Request body: \`${req.requestBody}\``);
      if (req.responseBody) lines.push(`  - Response body: \`${req.responseBody}\``);
    }
  }

  if (issue.crash) {
    lines.push("", "## Crash", "", `- **Kind:** ${issue.crash.kind}`);
    if (issue.crash.reason) lines.push(`- **Reason:** ${issue.crash.reason}`);
    if (issue.crash.exception) lines.push(`- **Exception:** ${issue.crash.exception}`);
    if (issue.crash.signal) lines.push(`- **Signal:** ${issue.crash.signal}`);
  }

  const attachments: [string, string | undefined][] = [
    ["Screenshot", issue.screenshot?.url],
    ["Highlighted region", issue.crop?.url],
    ["Screen recording", issue.video?.url],
    ["Voice note", issue.audio?.url],
    ["Session replay", issue.session?.url],
    ["App events", issue.events?.url],
    ["Crash report", issue.crash?.url],
    ...(issue.attachments?.map((att): [string, string | undefined] => [att.filename, att.url]) ?? []),
  ];
  const presentAttachments = attachments.filter((pair): pair is [string, string] => Boolean(pair[1]));
  if (presentAttachments.length > 0) {
    lines.push("", "## Attachments", "");
    for (const [label, url] of presentAttachments) {
      lines.push(`- ${label}: ${url}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
