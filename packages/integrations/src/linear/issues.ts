import type { LinearStateType, LinearWorkflowState } from "@tellfix/shared";

import {
  errorMessage,
  resolveToken,
  type DeliveryResult,
  type Destination,
  type FetchLike,
  type TokenSource,
} from "../destination.ts";
import { isRecord } from "../json.ts";
import { renderTicket, type Ticket } from "../ticket.ts";
import { workflowStates } from "./catalog.ts";
import { LinearApiError, linearGraphql, str } from "./client.ts";

/** How one kind of report is filed. */
export interface LinearIssueShape {
  labelIds?: string[];
  /** Absent: the team's default state. */
  stateId?: string;
}

export interface LinearIssuesOptions extends LinearIssueShape {
  teamId: string;
  projectId?: string;
  /** How feature requests are filed instead. Default: as bugs are. */
  feature?: LinearIssueShape;
  /** An OAuth access token, or a function that returns a fresh one. A
   *  `LinearApiError` it throws keeps its status (a 401 for a refresh token
   *  Linear has stopped taking). */
  token: TokenSource;
  apiUrl?: string;
  fetch?: FetchLike;
}

const CREATE = `mutation Create($input: IssueCreateInput!) {
  issueCreate(input: $input) { success issue { id identifier url } }
}`;

/**
 * Files one issue per ticket, with the same Markdown every ticket-shaped
 * destination writes. `externalId` is the issue's id, which stays the same
 * when the issue moves team (its identifier, ENG-123, doesn't); `url` is its
 * page.
 */
export function linearIssues(options: LinearIssuesOptions): Destination {
  return {
    kind: "linear",
    async deliver(ticket: Ticket): Promise<DeliveryResult> {
      const { title, body } = renderTicket(ticket);
      const shape = ticket.kind === "feature" ? (options.feature ?? options) : options;

      let token: string;
      try {
        token = await resolveToken(options.token);
      } catch (err) {
        return {
          ok: false,
          ...(err instanceof LinearApiError && { status: err.status }),
          error: `token: ${errorMessage(err)}`,
        };
      }

      let data;
      try {
        data = await linearGraphql({
          query: CREATE,
          variables: {
            input: {
              teamId: options.teamId,
              title,
              description: body,
              ...(options.projectId && { projectId: options.projectId }),
              ...(shape.labelIds && shape.labelIds.length > 0 && { labelIds: shape.labelIds }),
              ...(shape.stateId && { stateId: shape.stateId }),
            },
          },
          token,
          apiUrl: options.apiUrl,
          fetch: options.fetch,
        });
      } catch (err) {
        return { ok: false, ...(err instanceof LinearApiError && { status: err.status }), error: errorMessage(err) };
      }
      const created = isRecord(data.issueCreate) ? data.issueCreate : {};
      const issue = isRecord(created.issue) ? created.issue : {};
      const id = str(issue.id);
      const url = str(issue.url);
      if (created.success !== true || !id || !url) {
        return { ok: false, error: "Linear returned an unexpected issue body" };
      }
      return { ok: true, externalId: id, url };
    },
  };
}

interface IssueCallOptions {
  /** The issue's id, or its identifier (ENG-123). */
  issueId: string;
  token: TokenSource;
  apiUrl?: string;
  fetch?: FetchLike;
}

/** Where an issue is now, and where it could go: its team's states. */
export interface LinearIssueNow {
  id: string;
  identifier: string;
  url: string;
  state: LinearWorkflowState;
  /** The team it is in now, which may not be the one it was filed in. */
  teamStates: LinearWorkflowState[];
}

const ISSUE = `query Issue($id: String!) {
  issue(id: $id) {
    id identifier url
    state { id name type }
    team { id states(first: 100) { nodes { id name type position } } }
  }
}`;

/** Reads one issue's state. Throws `LinearApiError`. */
export async function getLinearIssue(options: IssueCallOptions): Promise<LinearIssueNow> {
  const data = await linearGraphql({
    query: ISSUE,
    variables: { id: options.issueId },
    token: await resolveToken(options.token),
    apiUrl: options.apiUrl,
    fetch: options.fetch,
  });
  const issue = isRecord(data.issue) ? data.issue : null;
  if (!issue) throw new LinearApiError(404, "Linear has no such issue");
  const [state] = workflowStates({ nodes: [issue.state] });
  const id = str(issue.id);
  if (!id || !state) throw new LinearApiError(502, "Linear returned an unexpected issue body");
  return {
    id,
    identifier: str(issue.identifier) ?? id,
    url: str(issue.url) ?? "",
    state,
    teamStates: workflowStates(isRecord(issue.team) ? issue.team.states : null),
  };
}

const UPDATE = `mutation Move($id: String!, $stateId: String!) {
  issueUpdate(id: $id, input: { stateId: $stateId }) { success }
}`;

/** Moves one issue to a state of its team. Throws `LinearApiError`. */
export async function setLinearIssueState(options: IssueCallOptions & { stateId: string }): Promise<void> {
  const data = await linearGraphql({
    query: UPDATE,
    variables: { id: options.issueId, stateId: options.stateId },
    token: await resolveToken(options.token),
    apiUrl: options.apiUrl,
    fetch: options.fetch,
  });
  if (!isRecord(data.issueUpdate) || data.issueUpdate.success !== true) {
    throw new LinearApiError(502, "Linear didn't move the issue");
  }
}

const CREATE_COMMENT = `mutation CommentCreate($input: CommentCreateInput!) {
  commentCreate(input: $input) { success comment { id } }
}`;

/** Posts a comment on one issue. Returns the created comment's id. Throws `LinearApiError`. */
export async function createLinearIssueComment(options: IssueCallOptions & { body: string }): Promise<{ id: string }> {
  const data = await linearGraphql({
    query: CREATE_COMMENT,
    variables: { input: { issueId: options.issueId, body: options.body } },
    token: await resolveToken(options.token),
    apiUrl: options.apiUrl,
    fetch: options.fetch,
  });
  const created = isRecord(data.commentCreate) ? data.commentCreate : {};
  const comment = isRecord(created.comment) ? created.comment : {};
  const id = str(comment.id);
  if (created.success !== true || !id) {
    throw new LinearApiError(502, "Linear returned an unexpected comment body");
  }
  return { id };
}

/** The first state (in Linear's order) of the first of `types` the team has. */
export function firstStateOf(
  states: readonly LinearWorkflowState[],
  types: readonly LinearStateType[],
): LinearWorkflowState | undefined {
  for (const type of types) {
    const found = states.find((s) => s.type === type);
    if (found) return found;
  }
  return undefined;
}
