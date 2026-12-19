// Starts a coding agent on every bug report Tellfix receives. Tellfix POSTs
// each report to this Cloudflare Worker (any server that speaks fetch runs it
// too). It checks the signature, drops what shouldn't start an agent, and
// starts yours: startAgent() asks GitHub to run the tellfix-fix workflow
// beside this file, and is the one function to change for another agent. It
// does no agent work itself, so it answers inside the 8 seconds Tellfix waits.
//
//   npm install standardwebhooks
//   wrangler secret put TELLFIX_WEBHOOK_SECRET
//   wrangler secret put GITHUB_TOKEN
//   wrangler deploy            (with GITHUB_REPOSITORY under "vars")
import { Webhook } from "standardwebhooks";

export interface Env {
  /** The webhook's signing secret, from the project's settings: "whsec_...". */
  TELLFIX_WEBHOOK_SECRET: string;
  /** A fine-grained token for the one repository, with Contents: read and write. */
  GITHUB_TOKEN: string;
  /** The repository the workflow is in: "owner/name". */
  GITHUB_REPOSITORY: string;
}

/** The parts of a report this reads. The rest stays behind. */
interface Report {
  id: string;
  test: boolean;
  projectId: string;
  kind: "bug" | "feature";
  importance: string | null;
  title: string;
}

/** Which reports start an agent. Nothing else stands between a report and a
 *  run, so keep it narrow: add `report.importance === "critical"`, a page, or
 *  a count of runs this hour. */
function wanted(report: Report): boolean {
  return !report.test && report.kind === "bug";
}

/** Starts your agent on one report. This is the only part that changes from
 *  one agent to the next: here it asks GitHub to run the tellfix-fix workflow.
 *  Only the ids and the title go on. The agent reads the report itself, so
 *  nothing a user typed reaches a workflow input or a shell. */
async function startAgent(report: Report, env: Env): Promise<Response> {
  const { id, projectId, title } = report;
  return fetch(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/dispatches`, {
    method: "POST",
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${env.GITHUB_TOKEN}`,
      "content-type": "application/json",
      "user-agent": "tellfix-agent-fix",
      "x-github-api-version": "2022-11-28",
    },
    body: JSON.stringify({ event_type: "tellfix-report", client_payload: { id, projectId, title } }),
    signal: AbortSignal.timeout(6_000),
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== "POST") return new Response("POST only", { status: 405 });
    // The raw body, exactly as it arrived: the signature is over these bytes.
    const body = await request.text();
    let delivery: { type: string; data: Report };
    try {
      delivery = new Webhook(env.TELLFIX_WEBHOOK_SECRET).verify(body, {
        "webhook-id": request.headers.get("webhook-id") ?? "",
        "webhook-timestamp": request.headers.get("webhook-timestamp") ?? "",
        "webhook-signature": request.headers.get("webhook-signature") ?? "",
      }) as { type: string; data: Report };
    } catch {
      return new Response("This didn't come from Tellfix", { status: 401 });
    }
    if (delivery.type !== "issue.created" || !wanted(delivery.data)) return new Response("Skipped");

    const started = await startAgent(delivery.data, env);
    // A 5xx has Tellfix try once more; the workflow drops a report it already has.
    if (!started.ok) return new Response(`The agent didn't start: HTTP ${started.status}`, { status: 502 });
    return new Response("Started", { status: 202 });
  },
};
