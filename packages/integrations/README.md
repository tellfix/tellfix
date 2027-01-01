# @tellfix/integrations

Send a Tellfix report to the tracker a team already uses. A `Destination`
takes a `Ticket` and returns where it landed. Six destinations ship: GitHub
issues (a GitHub App installation or a plain token), GitLab issues (OAuth on
gitlab.com, or an access token on any GitLab server), Azure DevOps work items
(Microsoft Entra sign-in or a personal access token), Linear issues (an OAuth
app, as an app actor), Jira Cloud issues (an Atlassian OAuth 2.0 app) and
Slack messages (a Slack app installed with OAuth, or a bot token).

No dependencies beyond `@tellfix/shared`. Runs anywhere `fetch` and WebCrypto
exist: Node 20+, Bun, Deno, Cloudflare Workers, Vercel.

## Use

```ts
import { githubIssues, type Ticket } from "@tellfix/integrations";

const dest = githubIssues({
  owner: "acme",
  repo: "web",
  token: process.env.GITHUB_TOKEN, // a PAT with issues:write, or see "GitHub App"
  labels: ["feedback"],
});

const ticket: Ticket = {
  id: issue.id,
  createdAt: issue.createdAt,
  text: issue.text,
  transcript: issue.audio?.transcript,
  metadata: issue.metadata,
  region: issue.region,
  links: {
    dashboard: `https://app.example.com/feedback/${issue.id}`,
    crop: cropUrl, // must be reachable without a login
  },
};

const result = await dest.deliver(ticket);
if (result.ok) console.log(result.url); // https://github.com/acme/web/issues/42
else console.error(result.status, result.error);
```

`deliver()` never throws. A network failure, a bad token or a GitHub error all
come back as `{ ok: false, status?, error }`, so the caller records the outcome
in one place.

## Install

Inside this monorepo the package is consumed from source:

```json
{ "dependencies": { "@tellfix/integrations": "workspace:*" } }
```

It is not on npm: the one Tellfix package for npm is the browser SDK,
[`@tellfix/web`](../web/README.md). Use this one from the repository.

## On its own

No Tellfix backend: with `@tellfix/server` reading the widget's
upload, every report becomes a GitHub issue from one file (`bun server.ts`).
Files are not stored here, so the ticket links only to your own page for the
report.

```ts
import { parseIngest, DEFAULT_INGEST_LIMITS } from "@tellfix/server";
import { githubIssues } from "@tellfix/integrations";

const github = githubIssues({
  owner: "acme",
  repo: "web",
  token: () => process.env.GITHUB_TOKEN ?? "", // an empty token fails the delivery
});

export default {
  async fetch(request: Request): Promise<Response> {
    const parsed = await parseIngest(request, DEFAULT_INGEST_LIMITS);
    if (!parsed.ok) return Response.json(parsed.body, { status: parsed.status });

    const { payload } = parsed;
    const id = crypto.randomUUID();
    const result = await github.deliver({
      id,
      createdAt: new Date().toISOString(),
      kind: payload.kind,
      importance: payload.importance,
      text: payload.text,
      metadata: payload.metadata,
      region: payload.region,
      links: { dashboard: `https://admin.example.com/reports/${id}` },
    });
    // Nothing else kept the report: tell the widget it failed rather than drop it.
    if (!result.ok) return Response.json({ error: result.error }, { status: 502 });
    return Response.json({ id, issue: result.url }, { status: 201 });
  },
};
```

## Destinations

```ts
interface Destination {
  readonly kind: string;                              // "github"
  deliver(ticket: Ticket): Promise<DeliveryResult>;
}

type DeliveryResult =
  | { ok: true; externalId: string; url: string }     // "42", the issue URL
  | { ok: false; status?: number; error: string };
```

`renderTicket(ticket)` produces the `{ title, body }` the GitHub destination
sends: the first line of the end-user's words as the title; the cropped
screenshot, the text, the transcript, a table of page/viewport/browser/user,
console errors and any slow interactions (each click or key press the page
took 200 ms or more to answer, newest first) in a `<details>`, and a link back
to the dashboard. It is plain Markdown, so a Linear destination can reuse it
unchanged.
`renderTicketHtml(ticket, { crop?, screenshot? })` says the same as escaped
HTML, for trackers whose rich text is HTML, plus an `environment` table (page,
browser, viewport, locale) on its own. `crop` and `screenshot` are the
tracker's own copies of the images; each replaces the public link everywhere
it would appear.

`renderTicketAdf(ticket, { crop?, screenshot? })` says it in Atlassian
Document Format, for Jira: `{ title, description, environment }`. Every value
from the report is a text node of its own, so nothing in it is read as
markup. `crop` and `screenshot` are the names the files were attached under:
each is named instead of linked.

`renderTicketBlocks(ticket)` says it once more as a Slack message:
`{ text, blocks }`, Block Kit blocks plus the `text` a notification shows.

A ticket can carry `files: { crop?, screenshot? }`, each
`{ name, contentType, load() }`, for destinations that keep their own copy of
the images instead of linking to them.

## GitHub

### With a token

`token` is a string or a function. A string is a personal access token
(fine-grained, `Issues: Read and write` on the repo). A function is called at
send time, so a short-lived token is never stale:

```ts
githubIssues({ owner, repo, token: () => app.installationToken(installationId) });
```

### As a GitHub App

For a SaaS, register a GitHub App (Settings → Developer settings → GitHub
Apps) with `Issues: Read and write` and `Metadata: Read-only`, subscribe to
the `Installation`, `Issues`, and `Issue comment` events, turn on "Request user
authorization (OAuth) during installation", and download its private key.

GitHub hands out the key as PKCS#1 (`BEGIN RSA PRIVATE KEY`); WebCrypto needs
PKCS#8. Convert once:

```sh
openssl pkcs8 -topk8 -nocrypt -in app.pem -out app.pkcs8.pem
```

```ts
import { githubApp, githubIssues, verifyGithubSignature } from "@tellfix/integrations";

const app = githubApp({ appId: "12345", privateKey: pkcs8Pem });

// After a customer installs the app, GitHub redirects to your setup URL with
// ?installation_id=N&code=C. installation_id alone can be forged: turn on
// "Request user authorization (OAuth) during installation" and check that the
// installing user can actually see it.
const app = githubApp({ appId, privateKey, clientId, clientSecret });
const userToken = await app.userToken(code);
const mine = (await app.userInstallations(userToken)).find((i) => i.id === installationId);
if (!mine) throw new Error("not your installation");
const repos = await app.installationRepos(installationId); // [{ fullName, private, ... }]

// Deliver as the app on that installation. Tokens are minted on demand and
// cached until shortly before they expire.
const dest = githubIssues({
  owner, repo,
  token: () => app.installationToken(installationId),
});

// On POST /webhooks/github:
const ok = await verifyGithubSignature(rawBody, req.headers.get("x-hub-signature-256"), secret);
```

`githubApp()` helpers throw a `GithubApiError` (with `status`) when GitHub
refuses: those failures are about the app's setup, not about one ticket.

Set `apiUrl` on both `githubApp()` and `githubIssues()` for GitHub Enterprise
Server.

## Azure DevOps

`azureDevopsWorkItems()` opens one work item per ticket. It uploads the
ticket's `files` (crop, screenshot, screen recording, voice note) as
attachments first, shows the image inline and links the rest from the report,
then creates the item, its fields and a link back to Tellfix in one call, so
a work item is never half-made. An uploaded file is never also linked
publicly; one whose upload fails falls back to its public link in `links`. A
current-sprint lookup for a team that no longer exists fails the delivery
rather than filing into the backlog.

Feature requests can be filed differently from everything else: `feature`
takes its own type, iteration, tags, priority and fields. Either way, a
request's importance replaces the priority (blocking 1, important 2, nice to
have 3) when the type has one.

Projects and teams are read page by page, so large organizations list in
full.

```ts
import { azureDevopsWorkItems } from "@tellfix/integrations";

const dest = azureDevopsWorkItems({
  organization: "acme",
  project: "Web",
  workItemType: "Bug",
  auth: { pat: process.env.ADO_PAT }, // or { bearer: () => entraAccessToken() }
  areaPath: "Web\\Checkout",              // the team that owns this area sees it on its board
  iteration: { currentFor: "Web Team" },  // or { path: "Web\\Sprint 4" }; omitted: the backlog
  tags: ["tellfix", "feedback"],
  priority: 2,
  bodyField: "Microsoft.VSTS.TCM.ReproSteps",   // Bugs read Repro Steps, not Description
  systemInfoField: "Microsoft.VSTS.TCM.SystemInfo",
  fields: { "Custom.Product": "Store" },  // the process's own required fields
  feature: { workItemType: "User Story", iteration: { path: "Web" }, tags: ["feature-request"], priority: 3 },
});
```

A PAT needs *Work Items: Read & write* and *Project and Team: Read*. Set
`baseUrl` for Azure DevOps Server.

What a work item type expects depends on the project's process (Agile, Scrum,
CMMI, Basic or a custom one). The catalog helpers read it, for a setup UI:

```ts
import { azureDevops, validateWorkItem } from "@tellfix/integrations";

const ado = azureDevops({ auth });
await ado.organizations();                     // Entra tokens only; a PAT is scoped to one org
await ado.projects("acme");                    // [{ id, name }]
await ado.teams("acme", project.id);
await ado.teamSettings("acme", project, team); // areas, sprints, backlog, and whether Bugs reach the board
await ado.workItemTypes("acme", project.id);   // hidden types (Test Case...) left out
await ado.workItemType("acme", project.id, "Bug"); // bodyField, systemInfoField, required fields

// Runs every rule without saving, for each kind of report: catches a missing
// required field or a renamed area before a report depends on the
// configuration. The error starts with the type it is about.
const check = await validateWorkItem(options); // { ok: true } | { ok: false, status?, error }
```

The catalog helpers throw `AzureDevopsApiError` (with `status`). A rejected
credential is reported as 401 even when Azure DevOps answers with a sign-in
page.

### Signing in with Microsoft Entra

Azure DevOps' own OAuth apps take no new registrations; Entra is the supported
way to act for a user. Register a multi-tenant app ("Accounts in any
organizational directory"), add the delegated **Azure DevOps** permissions
(`vso.work_write`, `vso.project`, `vso.profile`) and a client secret.

```ts
import { entraApp, pkcePair, EntraError } from "@tellfix/integrations";

const entra = entraApp({ clientId, clientSecret, redirectUri });
const { verifier, challenge } = await pkcePair();
redirect(entra.authorizeUrl({ state, codeChallenge: challenge }));

// On the redirect back:
const tokens = await entra.exchangeCode(code, verifier);
// { accessToken, refreshToken, expiresAt, account: { tenantId, objectId, name, username } }

// Later. Microsoft rotates refresh tokens: store the one you get back.
try {
  const next = await entra.refresh(tokens.refreshToken);
} catch (err) {
  if (err instanceof EntraError && err.code === "invalid_grant") {
    // revoked or expired: the user has to sign in again
  }
}
```

Entra does not cover organizations backed by personal Microsoft accounts yet;
use a PAT for those.

## Linear

`linearIssues()` files one issue per ticket through Linear's GraphQL API, with
the same title and Markdown body `renderTicket()` writes for GitHub.
`externalId` is the issue's id (it stays the same when the issue moves team)
and `url` its page.

```ts
import { linearIssues } from "@tellfix/integrations";

const dest = linearIssues({
  teamId: "...",                 // optional: projectId, labelIds, stateId
  feature: { labelIds: ["..."] }, // feature requests are filed like this instead
  token: () => freshAccessToken(), // an OAuth access token, or a function for one
});
```

`linearApp()` is the OAuth side: `authorizeUrl({ state })` (scopes `read`,
`issues:create`, and `comments:create`, `actor=app`), `exchangeCode(code)` and `refresh(refreshToken)`,
which return `{ accessToken, refreshToken, expiresAt }`. Linear's access tokens
last a day and each refresh replaces the refresh token, so keep what it
returns. `linear({ token })` lists teams and one team's states, labels and
projects for a picker; `getLinearIssue()` and `setLinearIssueState()` read and
move an issue for status sync; `verifyLinearSignature()` checks a webhook's
`Linear-Signature` and that its `webhookTimestamp` is within a minute. Every
call throws a `LinearApiError` with an HTTP-like `status` (401 for a token
Linear won't take); `deliver()` returns it instead.

## GitLab

`gitlabIssues()` files one issue per ticket on gitlab.com or any GitLab
server, with the Markdown `renderTicket()` writes. The screenshot and crop are
uploaded to the project first and shown from there (`renderTicket(ticket,
{ screenshot, crop })` puts a tracker's own copy in place of each public
link); a file that won't upload falls back to its link.

```ts
import { gitlabIssues } from "@tellfix/integrations";

const dest = gitlabIssues({
  projectId: 7,
  token: process.env.GITLAB_TOKEN!, // OAuth, or a personal/project/group access token with `api`
  baseUrl: "https://gitlab.example.com", // default https://gitlab.com
  labels: ["bug"],
  featureLabels: ["feature"],
});
```

`externalId` is the issue's key, `<host>:<project id>:<iid>` (`gitlabIssueKey()`,
`parseGitlabIssueKey()`), which survives a renamed project; `url` is its page. `gitlabApp()` is the OAuth
side, with PKCE: `authorizeUrl({ state, codeChallenge })` (scope `api`),
`exchangeCode(code, verifier)` and `refresh()`. `gitlab({ token, baseUrl })`
reads the user, a token's scopes and the projects it can file into;
`getGitlabIssueState()` and `setGitlabIssueState()` are for status sync; `createGitlabHook()`, `updateGitlabHook()`,
`deleteGitlabHook()` manage the project webhook that reports closes and
reopens, and `verifyGitlabToken()` checks its `X-Gitlab-Token`. Calls throw a
`GitlabApiError` with GitLab's HTTP `status`; `deliver()` returns it instead.

## Slack

`slackMessages()` posts one message per ticket: the title as a header, the
end-user's words, the screenshot, the details in two columns, and links back
to the report. `externalId` is `<channel id>/<message ts>` and `url` is the
message's permalink.

```ts
import { slackMessages } from "@tellfix/integrations";

const dest = slackMessages({
  channel: "C0123456789",        // the channel's id, not its name
  featureChannel: "C0987654321", // feature requests go here instead; optional
  token: process.env.SLACK_BOT_TOKEN, // xoxb-..., or a function called at send time
});
```

The token needs `chat:write`, and `chat:write.public` to post in public
channels the app hasn't been invited to. A private channel needs the app
invited (`/invite @YourApp`).

What an end-user types can't reach Slack as anything but words: `&`, `<` and
`>` are escaped, and every piece of text is `verbatim`, so `<!channel>`,
`@here` and `#general` in a report notify and link nothing. Long reports are
cut to Block Kit's limits with a link to the rest. The screenshot is shown
from `links.crop` (else `links.screenshot`), which Slack fetches itself: it
has to be reachable without a login.

Slack answers most failures with HTTP 200 and an error code, so the result's
`status` is worked out from the code: 401 when the token is dead (revoked,
or the app was removed), 403 for a missing permission, 404 for a channel
that isn't there, 410 for an archived one, 429 when rate limited. A rate
limit of a few seconds is waited out once. If the message posts but its
permalink can't be read, the delivery still succeeds with a link to the
channel: failing it would invite a retry, and a second message.

### As a Slack app

For a SaaS, create a Slack app (api.slack.com/apps), add a Redirect URL and
the bot scopes in `SLACK_BOT_SCOPES` (`chat:write`, `chat:write.public`,
`channels:read`, `groups:read`), and turn on public distribution so other
workspaces can install it. Leave token rotation off: `slackMessages()` takes a
token that doesn't expire, and Slack doesn't let rotation be turned off again.

```ts
import { slack, slackApp, verifySlackSignature } from "@tellfix/integrations";

const app = slackApp({ clientId, clientSecret, redirectUri });

// Send the browser to Slack. Sign `state` and check it on the way back: it
// is what ties the redirect to the person who started it.
redirect(app.authorizeUrl({ state }));

// On the redirect back, with ?code=C&state=S:
const install = await app.exchangeCode(code);
// { accessToken, scopes, team: { id, name }, botUserId, appId, enterpriseInstall }
// team is null for an org-wide (Enterprise Grid) install.
// Store accessToken encrypted: it posts as your app in that workspace.

// For a channel picker:
const catalog = slack({ token: install.accessToken });
await catalog.channels();          // [{ id, name, private, member }], by name
await catalog.channel("C0123...");  // one, with `archived`

// On POST /webhooks/slack (app_uninstalled, tokens_revoked), with the raw body:
const ok = await verifySlackSignature(
  rawBody,
  {
    signature: req.headers.get("x-slack-signature"),
    timestamp: req.headers.get("x-slack-request-timestamp"),
  },
  signingSecret,
);
```

`exchangeCode()` and the catalog throw a `SlackApiError` (with `status` and
Slack's `code`). `channels()` lists every public channel and the private ones
the app is in, up to 3,000; past that, look one up by id. A request older
than five minutes fails `verifySlackSignature()`, as Slack advises, so a
captured request can't be replayed. Set `apiUrl` (and `authorizeUrl`) to
point at another Slack, such as a fake in tests.

## Jira

`jiraIssues()` files one Jira Cloud issue per ticket, then attaches the
screenshot and the crop and adds a remote link back to the report
(`globalId` `tellfix:<ticket id>`, so sending it again updates the link).
`externalId` is the issue key and `url` is `<site>/browse/<key>`. Once the
issue exists, a file or the link that won't go is passed to `onWarning` and
the delivery still succeeds: failing it would invite a retry, and a second
issue.

```ts
import { jiraIssues } from "@tellfix/integrations";

const dest = jiraIssues({
  cloudId: "1324a887-45db-1bf4-1e99-ef0ff456d421", // from accessibleResources()
  siteUrl: "https://acme.atlassian.net",
  projectId: "10000",
  issueTypeId: "10004",
  labels: ["tellfix"],
  environment: true,                  // the type has the Environment field
  fields: { customfield_10050: { id: "10100" } }, // the type's own required fields
  feature: { issueTypeId: "10001", labels: ["tellfix", "feature-request"] },
  token: () => accessToken(),         // a function: access tokens live an hour
  onWarning: (message) => console.warn(message),
});
```

`getJiraIssueState()` reads an issue's status, status category (`new`,
`indeterminate` or `done`) and resolution. `transitionJiraIssue({ to: "done"
| "open" })` moves it with the first transition its workflow offers into that
category; `moved: false` when there is none (the account can't transition
issues, or the workflow has no way there). `parseJiraIssueUrl()` reads back
the URL `deliver` returned.

### As an Atlassian app

Create an OAuth 2.0 (3LO) app in the Atlassian developer console with the
Jira scopes `read:jira-work`, `write:jira-work` and `manage:jira-webhook`, and
a callback URL. `offline_access` is asked for at sign-in, for refresh tokens.

```ts
import { jira, jiraApp, jiraProjectsJql, registerJiraWebhook, verifyJiraWebhookJwt } from "@tellfix/integrations";

const app = jiraApp({ clientId, clientSecret, redirectUri });
redirect(app.authorizeUrl({ state }));

// On the redirect back, with ?code=C&state=S:
const tokens = await app.exchangeCode(code); // { accessToken, refreshToken, expiresAt }
const sites = await app.accessibleResources(tokens.accessToken); // [{ id, name, url, scopes }]

// Refresh tokens rotate: keep the new pair straight away.
const next = await app.refresh(tokens.refreshToken!);

// For the pickers:
const catalog = jira({ cloudId: sites[0].id, token: next.accessToken });
await catalog.projects();                  // [{ id, key, name }]
await catalog.issueTypes("10000");         // [{ id, name }], no sub-tasks
await catalog.issueType("10000", "10004"); // { environment, labels, priorities?, required, unsupported }

// Status changes: one dynamic webhook per site, refreshed before 30 days.
const { id } = await registerJiraWebhook({ cloudId, token, url, jql: jiraProjectsJql(["10000"]) });
const ok = await verifyJiraWebhookJwt(req.headers.get("authorization"), { secret: clientSecret, audience: clientId });
```

Everything here throws a `JiraApiError` (with `status`). A refresh token
Atlassian won't take any more is a 401. Set `authUrl` and `apiUrl` to point at
another Atlassian, such as a fake in tests.

## Writing a destination

One file, one factory, no framework:

```ts
import { renderTicket, type Destination } from "@tellfix/integrations";

export function linearIssues(opts: { teamId: string; apiKey: string }): Destination {
  return {
    kind: "linear",
    async deliver(ticket) {
      const { title, body } = renderTicket(ticket);
      // ...call Linear, return { ok: true, externalId, url } or { ok: false, status, error }
    },
  };
}
```

Take `fetch` as an option so the tests can inject a fake, and never throw from
`deliver`.
