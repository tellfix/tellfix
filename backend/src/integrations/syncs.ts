import type { IntegrationProvider, IssueStatus } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import type { IssueRecord } from "../store/types.ts";
import { asanaSync } from "./asana-sync.ts";
import { intercomSync } from "./intercom-sync.ts";
import { zendeskSync } from "./zendesk-sync.ts";
import { azureDevopsSync } from "./azure-devops-sync.ts";
import { clickupSync } from "./clickup-sync.ts";
import { githubSync } from "./github-sync.ts";
import { gitlabSync } from "./gitlab-sync.ts";
import { jiraSync } from "./jira-sync.ts";
import { linearSync } from "./linear-sync.ts";
import { notionSync } from "./notion-sync.ts";
import { mondaySync } from "./monday-sync.ts";
import { basecampSync } from "./basecamp-sync.ts";
import { wrikeSync } from "./wrike-sync.ts";
import { teamworkSync } from "./teamwork-sync.ts";
import { shortcutSync } from "./shortcut-sync.ts";
import { trelloSync } from "./trello-sync.ts";
import { pushStatus, type StatusSync } from "./status-sync.ts";

/** Every tracker with two-way status sync (status-sync.ts). */
const SYNCS: readonly StatusSync[] = [
  githubSync,
  azureDevopsSync,
  linearSync,
  shortcutSync,
  gitlabSync,
  jiraSync,
  clickupSync,
  trelloSync,
  asanaSync,
  zendeskSync,
  intercomSync,
  notionSync,
  mondaySync,
  basecampSync,
  wrikeSync,
  teamworkSync,
];

/**
 * After a triage change: move what `issue` was sent as in every tracker
 * that syncs, except `except`, the one a pulled change came from (it is
 * already there). A report sent to GitHub, Linear, Shortcut, GitLab, Jira, ClickUp, Trello, Asana,
 * Notion, Zendesk, Intercom, Monday.com, Basecamp, Wrike and Teamwork stays in step with all of them, whichever side moves. Never throws.
 */
export function pushStatusEverywhere(
  deps: Deps,
  before: IssueStatus,
  issue: IssueRecord,
  except?: IntegrationProvider,
): Promise<unknown> {
  return Promise.all(SYNCS.filter((s) => s.provider !== except).map((s) => pushStatus(deps, s, before, issue)));
}
