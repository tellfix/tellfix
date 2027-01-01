# Self-hosting Tellfix

You can self-host for your team or clients without a Tellfix subscription.
See [licensing](../LICENSING.md) for the npm versions to use and how to
offer source to users when you modify the app.

Tellfix runs on the database, file storage and host you already have. Pick
one of each; the backend reads the choice from its environment at boot and
refuses to start if a chosen option is missing its settings.

| Choice | Options | Setting |
|---|---|---|
| Database | `postgres` (default), `convex`, `custom` | `DATABASE_DRIVER` |
| Uploaded files | `local` (development only), `s3`, `r2`, `convex`, `custom` | `STORAGE_DRIVER` |
| Host | Node server (Docker), Azure Functions, Cloudflare Workers | which entry you deploy |

The two drivers are independent, so any database goes with any file store.
`postgres` is any Postgres: your own, Docker, Supabase, Neon, AWS RDS. `s3` is
anything that speaks the S3 API: AWS S3, MinIO, Supabase Storage, Backblaze B2,
DigitalOcean Spaces. `r2` is Cloudflare R2 with its settings filled in.
`custom` is a database or file store you write yourself, though a backend
built from parts is the better way to bring one (see the last section).

| You want | Set |
|---|---|
| Supabase for data, AWS S3 for files | `DATABASE_DRIVER=postgres` with Supabase's connection string, `STORAGE_DRIVER=s3` |
| Everything on AWS | `postgres` on RDS, `s3` with the keys left empty so the instance's IAM role is used |
| Everything on Convex | `DATABASE_DRIVER=convex`, `STORAGE_DRIVER=convex` |
| Postgres with Cloudflare R2 | `DATABASE_DRIVER=postgres`, `STORAGE_DRIVER=r2` |
| Everything on Cloudflare | the Workers entry: Postgres through Hyperdrive, files in an R2 binding (below) |
| MongoDB, or anything else not listed | your own `Store` in a backend built from parts |

## Settings for each option

Always required: `AUTH_SECRET` (`openssl rand -base64 32`), `PUBLIC_API_URL`
(where the backend is reachable), `AUTH_URL` (`<PUBLIC_API_URL>/api/auth`) and
`DASHBOARD_ORIGIN`. Everything else is in `backend/src/env.ts`.

There is no paywall unless Dodo Payments is set up: `DODO_API_KEY` and the
six tier products (`DODO_PRODUCT_STARTER_*`, `DODO_PRODUCT_TEAM_*`,
`DODO_PRODUCT_AGENCY_*`, each `_MONTHLY` and `_ANNUAL`). Until then nobody could pay, so nobody is asked to
(the server logs a warning at startup) and the dashboard shows no billing
page. `BILLING_DISABLED=true` turns the paywall off on an install that has
them; the billing page stays, so checkout can still be tried. The rest of
billing: `DODO_ENVIRONMENT` (`test_mode` unless `live_mode`; a key works only
against its own environment), `DODO_WEBHOOK_SECRET` (without it every payment
event is refused), the tier product ids `DODO_PRODUCT_STARTER_MONTHLY`,
`DODO_PRODUCT_STARTER_ANNUAL`, `DODO_PRODUCT_TEAM_MONTHLY`,
`DODO_PRODUCT_TEAM_ANNUAL`, `DODO_PRODUCT_AGENCY_MONTHLY` and
`DODO_PRODUCT_AGENCY_ANNUAL`, the optional product ids of plans no longer sold
(`DODO_PRODUCT_PRO_MONTHLY` and `DODO_PRODUCT_PRO_ANNUAL` for the Founding plan,
`DODO_PRODUCT_BUSINESS_MONTHLY` and `DODO_PRODUCT_BUSINESS_ANNUAL`), which only
let their subscriptions' webhooks be read, and `BILLING_EXEMPT_EMAILS` (comma-separated
accounts let past the paywall without a subscription). The backend sends each
report counted toward a Starter, Team or Agency plan to Dodo as a
`tellfix.report` usage event; a meter on each of those products turns the ones
past its free threshold into overage, and an Owner's spend cap stops the events
once it is reached. The Founding and Business plans have no overage: nothing is
sent for them.

| Option | Needs |
|---|---|
| `DATABASE_DRIVER=postgres` | `DATABASE_URL`, then `pnpm -F @tellfix/backend db:migrate` |
| `DATABASE_DRIVER=convex` or `STORAGE_DRIVER=convex` | `CONVEX_URL`, `TELLFIX_SERVER_SECRET` (also set on the Convex deployment) |
| `STORAGE_DRIVER=s3` | `S3_BUCKET`, `S3_REGION`; `S3_ENDPOINT` for anything but AWS itself; `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` unless an IAM role supplies them; `S3_FORCE_PATH_STYLE=true` for MinIO and Supabase Storage |
| `STORAGE_DRIVER=r2` | `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` |
| `DATABASE_DRIVER=custom` or `STORAGE_DRIVER=custom` | a custom entry that passes its own `store` or `storage` to `createApp()` (below) |
| Sign-in with Google | `GOOGLE_ID`, `GOOGLE_SECRET` (without both, sign-in is by email only) |
| Sign-in by email | `EMAIL_DRIVER=resend`, `RESEND_API_KEY`, `EMAIL_FROM`; or on Cloudflare Workers `EMAIL_DRIVER=cloudflare` and `EMAIL_FROM` (see below) |
| A code instead of a link | `AUTH_EMAIL_MODE=code`, or `both` for a code and a link in one email (default `link`) |
| Sign-in with Google only | `AUTH_EMAIL_MODE=off`, with `GOOGLE_ID` and `GOOGLE_SECRET` (the server refuses to start without them) |
| Only your company signs in | `AUTH_ALLOWED_EMAIL_DOMAINS=acme.com` (comma-separated; unset lets anyone in) |
| An account app directories' reviewers can sign in to | `AUTH_REVIEWER_EMAIL`, a fixed 6-digit `AUTH_REVIEWER_CODE` and the date it stops working, `AUTH_REVIEWER_UNTIL` (all three or none; needs `AUTH_EMAIL_MODE` `code` or `both`). That address is sent no email until then, and gets past the paywall. Use an address you control, on a domain `AUTH_ALLOWED_EMAIL_DOMAINS` allows if that is set. Demo data only; a new code and date for each review |
| GitHub destinations | `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET` |
| Azure DevOps destinations | `INTEGRATIONS_ENCRYPTION_KEY` (below) |
| Shortcut destinations | `INTEGRATIONS_ENCRYPTION_KEY` (below) |
| ClickUp destinations | `CLICKUP_CLIENT_ID`, `CLICKUP_CLIENT_SECRET` and `INTEGRATIONS_ENCRYPTION_KEY` (below) |
| Trello destinations | `TRELLO_CLIENT_ID`, `TRELLO_CLIENT_SECRET` and `INTEGRATIONS_ENCRYPTION_KEY` (below) |
| Asana destinations | `ASANA_CLIENT_ID`, `ASANA_CLIENT_SECRET` and `INTEGRATIONS_ENCRYPTION_KEY` (below) |
| Zendesk destinations | `ZENDESK_CLIENT_ID`, `ZENDESK_CLIENT_SECRET` and `INTEGRATIONS_ENCRYPTION_KEY` (below) |
| Intercom destinations | `INTERCOM_CLIENT_ID`, `INTERCOM_CLIENT_SECRET` and `INTEGRATIONS_ENCRYPTION_KEY` (below) |
| Notion destinations | `NOTION_CLIENT_ID`, `NOTION_CLIENT_SECRET` and `INTEGRATIONS_ENCRYPTION_KEY` (below); `NOTION_WEBHOOK_TOKEN` for status synced back from Notion |
| Monday.com destinations | `MONDAY_CLIENT_ID`, `MONDAY_CLIENT_SECRET`, `MONDAY_SIGNING_SECRET` and `INTEGRATIONS_ENCRYPTION_KEY` (below) |
| Basecamp destinations | `BASECAMP_CLIENT_ID`, `BASECAMP_CLIENT_SECRET` and `INTEGRATIONS_ENCRYPTION_KEY` (below) |
| Wrike destinations | `WRIKE_CLIENT_ID`, `WRIKE_CLIENT_SECRET` and `INTEGRATIONS_ENCRYPTION_KEY` (below) |
| Teamwork destinations | `TEAMWORK_CLIENT_ID`, `TEAMWORK_CLIENT_SECRET` and `INTEGRATIONS_ENCRYPTION_KEY` (below) |
| Slack destinations | `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_SIGNING_SECRET` and `INTEGRATIONS_ENCRYPTION_KEY` (below) |
| Linear destinations | `LINEAR_CLIENT_ID`, `LINEAR_CLIENT_SECRET`, `LINEAR_WEBHOOK_SECRET` and `INTEGRATIONS_ENCRYPTION_KEY` (below); see [`linear.md`](linear.md) |
| GitLab destinations | `INTEGRATIONS_ENCRYPTION_KEY` (below) for a GitLab server of a Team's own, connected with a token; `GITLAB_CLIENT_ID` and `GITLAB_CLIENT_SECRET` to sign in to gitlab.com; see [`gitlab.md`](gitlab.md) |
| Jira Cloud destinations | `JIRA_CLIENT_ID`, `JIRA_CLIENT_SECRET` and `INTEGRATIONS_ENCRYPTION_KEY` (below) |
| The Shopify app (`integrations/shopify`), served under `/shopify` | `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET` (the app's client id and secret) and `INTEGRATIONS_ENCRYPTION_KEY` (below) |
| Webhook destinations (Zapier, n8n, Make, your own server) | `INTEGRATIONS_ENCRYPTION_KEY` (below); `WEBHOOKS_ALLOW_PRIVATE_URLS` optional; `WEBHOOK_AUTO_PAUSE_AFTER` (default 20, `0` off): pause an endpoint after that many events in a row (new reports or status changes) fail for good |
| Microsoft Teams and Discord destinations | `INTEGRATIONS_ENCRYPTION_KEY` (below) |
| Duplicate reports compared by meaning, each project with its own OpenAI key (Settings → Duplicate detection) | `INTEGRATIONS_ENCRYPTION_KEY` (below), which seals the keys. Without it, similar reports are still found by page, element, console errors and wording |
| Voice notes transcribed | `TRANSCRIPTION_PROVIDER=groq` with `GROQ_API_KEY`, or `openai` with `OPENAI_API_KEY`; `TRANSCRIPTION_MODEL` overrides the provider's default (unset provider: no transcripts) |
| A Reply-To on the email Tellfix sends | `EMAIL_REPLY_TO` |
| A waitlist form on your own site | `MARKETING_ORIGIN`, the comma-separated origins allowed to POST `/waitlist` |
| Bigger or smaller uploads | `MAX_SCREENSHOT_BYTES` (5 MB), `MAX_AUDIO_BYTES` (10 MB), `MAX_VIDEO_BYTES` (50 MB), `MAX_SESSION_BYTES` (15 MB) |
| More or fewer reports before `/ingest` answers 429 | `INGEST_RATE_LIMIT_PER_IP` (default 60), `INGEST_RATE_LIMIT_PER_PROJECT` (default 1000), per `INGEST_RATE_LIMIT_WINDOW_SECONDS` (default 600, ten minutes; 1 or more); a max of 0 turns that limit off. Counted in the database (Postgres or Convex), so it holds across replicas |
| Client IP extraction behind a reverse proxy | `TRUSTED_PROXY`: `none` (default, ignores proxy headers and uses the socket peer address), `cloudflare` (trusts `CF-Connecting-IP`, set automatically on Cloudflare Workers), or a positive whole number of trusted reverse proxies appending to `X-Forwarded-For`. `compose.yaml` sets `1` (Caddy in front) and `compose.behind-proxy.yaml` `2` (your proxy, then Caddy); change it in the root `.env`, since compose overrides `backend/.env`. Unset on Azure Functions (the host sets `FUNCTIONS_WORKER_RUNTIME`) means `1`. With Cloudflare's proxy in front of the bundled Caddy, add [Cloudflare's IP ranges](https://www.cloudflare.com/ips/) to `trusted_proxies` in `deploy/Caddyfile` and set `2`: Caddy drops `CF-Connecting-IP`, since anyone could send it. Before this setting existed the headers were always read; with `none`, everyone behind a proxy shares one IP, and the API logs a warning once |
| Another port for the Node server | `PORT` (default 8787) |
| Delete old reports | `RETENTION_DAYS` (below; default 0, which keeps every report) |
| Delete old webhook de-duplication ids | `WEBHOOK_EVENTS_RETENTION_DAYS` (below; default 30; 0 keeps them forever) |

A code suits people who read email on a different device from the one they
sign in on, or whose mail scanner opens links before they do. Only the newest
code sent to an address works, and each address gets five attempts in any 15
minutes, which is also how long a code lives. The fifth wrong attempt cancels
the code, and no code is accepted until earlier attempts are 15 minutes old.
That also means anyone who knows an address can hold its email sign-in off
for 15 minutes at a time; Google sign-in is unaffected. Link-only sign-in has
no such limit, since its token cannot be guessed.

## GitHub

A Team installs your GitHub App (Settings → Destinations → Connect GitHub),
and each project then opens an issue for every new report in the repository
it picks. The app needs the **Issues (Read & write)** repository permission,
and its webhook (`<publicUrl>/webhooks/github`, signed with
`GITHUB_WEBHOOK_SECRET`) needs the **Issues** and **Issue comment** events as
well as the installation events.

Status syncs both ways while a project's GitHub destination has "Close and
reopen issues on both sides" on (the default). Resolving or closing a report
closes its issue (as completed, or as not planned), and reopening it reopens
the issue. Closing the issue on GitHub resolves the report, or closes it as
won't fix or duplicate when GitHub was told not planned or duplicate; reopening
it reopens the report. Changes within one side, such as resolved to closed,
stay where they are. An app without the Issues event still files issues; only
GitHub's side of the sync is missing.

Comment sync is opt-in per destination ("Sync comments both ways", off by
default). When enabled, new comments from GitHub appear on the linked report
(requires the **Issue comment** webhook event; without it, inbound comment sync
does nothing) and public comments posted in Tellfix sync to the linked GitHub
issue (internal comments stay in Tellfix). Edits and deletions do not sync
between Tellfix and GitHub.

## Azure DevOps

A Team connects an Azure DevOps organization with a personal access token
(Settings → Destinations), and each project then files every new report as a
work item on the board it picks. The token is stored, so it is sealed
(AES-256-GCM) with `INTEGRATIONS_ENCRYPTION_KEY`, a 32-byte key in base64:

```
openssl rand -base64 32
```

Without it, Azure DevOps answers 503 and the dashboard says it isn't set up.
An unusable key stops the backend from starting. Keep it with your other
secrets: changing or losing it makes every stored token unreadable, and each
Team has to paste its token again (and connect Slack, Linear, GitLab and Jira again).

`AZURE_DEVOPS_URL` points the backend at another Azure DevOps (default
`https://dev.azure.com`). Development uses it for the local fake:
`pnpm -F @tellfix/backend fake:ado`, then
`AZURE_DEVOPS_URL=http://localhost:8790`, organization `acme`, token
`fake-pat`.

The token needs **Work Items (Read & write)** and **Project and Team
(Read)**. Work items are created as the token's owner, so a service account's
token keeps working when people leave. When Azure DevOps rejects the token
(expired or revoked), deliveries stop and the dashboard asks for a new one.

## Shortcut

A Team connects a Shortcut workspace with an API token (Settings →
Destinations), and each project then files every new report as a story in the
workflow state it picks, as a bug or a feature. The token is sealed with
`INTEGRATIONS_ENCRYPTION_KEY` (above). When Shortcut rejects it, deliveries
stop and the dashboard asks for a new one.

Status syncs both ways while "Move stories and reports to done, and back, on
both sides" is on (the default): resolving or closing a report moves its story
to the done state the project picked, and reopening moves it back. Moving the
story into or out of a done state resolves or reopens the report. Shortcut
tells Tellfix through a webhook at `<publicUrl>/webhooks/shortcut/<connection
id>`, signed with a secret Tellfix makes for each connection. Connecting adds
the webhook with the token when Shortcut allows it (an admin's token);
otherwise the dashboard shows the URL and secret for an admin to add under
Shortcut's Settings → Integrations → Webhooks. Shortcut's API can't remove a
webhook, so delete it there after disconnecting, and after changing
`INTEGRATIONS_ENCRYPTION_KEY`: reconnecting then makes a new secret, and the
old webhook's events are refused.

`SHORTCUT_URL` points the backend at another Shortcut (default
`https://api.app.shortcut.com`). Development uses it for the local fake:
`pnpm -F @tellfix/backend fake:shortcut`, then
`SHORTCUT_URL=http://localhost:8789`, token `fake-shortcut-token`.

## ClickUp

A Team connects ClickUp by approving your ClickUp OAuth app (Settings →
Destinations → Connect ClickUp), and each project then files every new report
as a task in the list it picks, with the screenshot and other files attached
to the task. ClickUp has no scopes: the person approving picks the Workspaces
Tellfix may use, and tasks are created as them. The token ClickUp hands over
doesn't expire; it is sealed with `INTEGRATIONS_ENCRYPTION_KEY` (above), and
ClickUp needs that key as well as its app. Without `CLICKUP_CLIENT_ID` and
`CLICKUP_CLIENT_SECRET` the dashboard says ClickUp isn't set up. When ClickUp
rejects the token (the app's access was revoked), deliveries stop and the
dashboard asks to connect again.

To set it up:

1. In ClickUp, as an owner or admin of a Workspace, open your avatar →
   **Settings → Apps → Create new app**. Set the redirect URL to
   `<PUBLIC_API_URL>/api/integrations/clickup/callback`.
2. Set `CLICKUP_CLIENT_ID` and `CLICKUP_CLIENT_SECRET` on the backend to the
   app's Client ID and Client Secret, and deploy.

Status syncs both ways while "Move tasks and reports to done, and back, on
both sides" is on (the default): resolving or closing a report moves its task
to the closed status the project picked, and reopening moves it back to the
status new tasks start in. Moving the task into or out of a closed (or done)
status resolves or reopens the report. Saving the destination adds a webhook
in the list's Workspace, scoped to the list and sent to
`<publicUrl>/webhooks/clickup/<connection id>/<project id>`; ClickUp signs
its events (`X-Signature`) with a secret it makes, which Tellfix keeps sealed
in the destination. Changing the list, turning sync off, removing the
destination or disconnecting removes the webhook again. Nothing else needs
setting up for the webhooks.

`CLICKUP_URL` points the backend at another ClickUp (default
`https://api.clickup.com` for the API and `https://app.clickup.com` for the
sign-in and task pages). Development uses it for the local fake:
`pnpm -F @tellfix/backend fake:clickup`, then
`CLICKUP_URL=http://localhost:8794`, `CLICKUP_CLIENT_ID=fake-clickup-client`
and `CLICKUP_CLIENT_SECRET=fake-clickup-secret`. Its "Revoke access" page is
at `http://localhost:8794/settings/apps`.

## Trello

A Team connects Trello by approving your Trello OAuth 2.0 client on
Atlassian's consent screen (Settings → Destinations → Connect Trello), and
each project then files every new report as a card in the list it picks, with
the screenshot uploaded as the card's cover and linked in the Markdown
description. Tellfix asks for `read:board:trello`, `write:board:trello`,
`read:member:trello` and `offline_access`, and signs in with PKCE. Atlassian's
access tokens last an hour: Tellfix keeps the access and refresh tokens sealed
together with `INTEGRATIONS_ENCRYPTION_KEY` (above) and refreshes them when
they run out, storing the new refresh token each time (each works once).
Without `TRELLO_CLIENT_ID` and `TRELLO_CLIENT_SECRET` the dashboard says
Trello isn't set up. When Trello rejects the token, or Atlassian refuses the
refresh token (the access was revoked, or nothing used it for 90 days),
deliveries stop and the dashboard asks to connect again.

To set it up:

1. At <https://trello.com/apps/admin>, create a Power-Up (it needs a
   Workspace) and open its **OAuth 2.0** settings. Pick a confidential client,
   enable the three Trello scopes above and add the callback URL
   `<PUBLIC_API_URL>/api/integrations/trello/callback`.
2. Set `TRELLO_CLIENT_ID` and `TRELLO_CLIENT_SECRET` on the backend to the
   client's id and secret, and deploy.
3. Tellfix saves the member's name as the connection label. For a public
   app, register that storage in **Privacy and compliance** and add your
   privacy policy URL. Set `TRELLO_PLUGIN_ID` to the Power-Up's ID and
   `TRELLO_PRIVACY_SECRET` to the separate secret under **Trello Auth**.
   The daily job checks [Trello's privacy feed](https://developer.atlassian.com/cloud/trello/guides/compliance/personal-data-storage-gdpr/).
   Profile changes clear the saved name. Account deletion removes that
   member's connections and their destinations. Keep the scheduler running
   and check for errors, as Trello requires polling at least every 14 days.

Status syncs both ways once the project picks the list resolved reports move
to, while "Move cards and reports to done, and back, on both sides" is on:
resolving or closing a report moves its card to that done list, and reopening
it moves the card back to the list new cards go to (and out of the archive).
Moving a card into the done list, or archiving it, resolves the report;
moving it out, or sending it back to the board, reopens it. Each card gets its
own webhook when it is filed, sent to
`<publicUrl>/webhooks/trello/<connection id>`; Trello checks that address
with a HEAD request first, and signs every event (`X-Trello-Webhook`) with
your client secret over the body and that address. Trello can't list an
OAuth 2.0 client's webhooks, so Tellfix doesn't delete them itself: once a
card no longer syncs (sync turned off, the destination changed or removed,
the connection disconnected), its webhook's next event is answered `410 Gone`
and Trello deletes it.

`TRELLO_URL` points the backend at another Trello (default
`https://auth.atlassian.com` for the sign-in and `https://api.trello.com` for
the API). Development uses it for the local fake:
`pnpm -F @tellfix/backend fake:trello`, then
`TRELLO_URL=http://localhost:8786`, `TRELLO_CLIENT_ID=fake-trello-client` and
`TRELLO_CLIENT_SECRET=fake-trello-secret`. Its "Revoke access" page is at
`http://localhost:8786/apps`, and `FAKE_TRELLO_TOKEN_TTL=30` makes every call
refresh the token first.

## Asana

A Team connects Asana by approving your Asana app (Settings → Destinations →
Connect Asana), and each project then files every new report as a task in the
project it picks, optionally in a section (and feature requests in another),
with the screenshot uploaded as an attachment and shown in the task's
description. Tellfix asks only for granular scopes, never Full permissions:
`tasks:read`, `tasks:write`, `attachments:write`, `workspaces:read`,
`projects:read`, `users:read`, `webhooks:read`, `webhooks:write` and
`webhooks:delete`, and signs in with PKCE. Asana's access tokens last an hour:
Tellfix keeps the access and refresh tokens sealed together with
`INTEGRATIONS_ENCRYPTION_KEY` (above) and refreshes them when they run out.
Without `ASANA_CLIENT_ID` and `ASANA_CLIENT_SECRET` the dashboard says Asana
isn't set up. When Asana rejects the token or the refresh (the app was
revoked), deliveries stop and the dashboard asks to connect again.

To set it up:

1. At <https://app.asana.com/0/my-apps>, create an app. Under **OAuth**, add
   the redirect URL `<PUBLIC_API_URL>/api/integrations/asana/callback`, and
   pick the scopes above in its permission scopes.
2. Set `ASANA_CLIENT_ID` and `ASANA_CLIENT_SECRET` on the backend to the app's
   client id and secret, and deploy.

Status syncs both ways while "Mark tasks and reports done, and not done, on
both sides" is on: resolving or closing a report marks its task complete, and
reopening it marks the task incomplete. Marking the task complete resolves the
report; marking it incomplete reopens it. Saving the destination adds one
webhook to the Asana project (for tasks whose `completed` changed), sent to
`<publicUrl>/webhooks/asana/<connection id>/<project id>/<key>`, so
`publicUrl` must be reachable from Asana over HTTPS. Asana checks the address
with a handshake (`X-Hook-Secret`, which Tellfix echoes back and keeps sealed)
and signs every event with it (`X-Hook-Signature`, an HMAC-SHA256 of the
body). It also sends a heartbeat (an empty list of events) every 8 hours, and
deletes a webhook whose address has failed for 24 hours; save the destination
again to add a new one. Turning sync off, changing or removing the
destination, deleting the project or disconnecting Asana deletes the webhook;
one Tellfix could not delete is answered `410 Gone`, and Asana deletes it.

`ASANA_URL` points the backend at another Asana (default
`https://app.asana.com`). Development uses it for the local fake:
`pnpm -F @tellfix/backend fake:asana`, then
`ASANA_URL=http://localhost:8802`, `ASANA_CLIENT_ID=fake-asana-client` and
`ASANA_CLIENT_SECRET=fake-asana-secret`. Its "Revoke access" page is at
`http://localhost:8802/apps`, and `FAKE_ASANA_TOKEN_TTL=30` makes every call
refresh the token first.

## Zendesk

A Team connects a Zendesk account by typing its address and allowing your
Zendesk OAuth client on that account's own sign-in (Settings → Destinations →
Connect Zendesk), and each project then files every new report as a ticket,
assigned to the group it picks (or Zendesk's default) and tagged `tellfix`
plus any tags it adds. The report goes in as an internal note in HTML, with
the screenshot, the highlighted region and any recording uploaded and
attached. The person who connected Zendesk is the requester, never the
person the site says sent the report: nothing proves who that is (a visitor
can call `Tellfix.identify()` with anyone's email), and Zendesk would add
them as an end user and email them. Who the site said sent it is in the
note. Tellfix asks for the `read` and `write` scopes and signs in with
PKCE. Zendesk's tokens don't expire: Tellfix keeps the token sealed with
`INTEGRATIONS_ENCRYPTION_KEY` (above). Without `ZENDESK_CLIENT_ID` and
`ZENDESK_CLIENT_SECRET` the dashboard says Zendesk isn't set up. When Zendesk
rejects the token (the client was revoked in the account), deliveries stop
and the dashboard asks to connect again.

An OAuth client that other companies' Zendesk accounts sign in to has to be a
**global** OAuth client, which Zendesk grants to Marketplace developers:

1. Get a Zendesk developer account (a sponsored `d3v-` subdomain) through
   the Zendesk Marketplace developer programme.
2. In that account, open Admin Center → Apps and integrations → APIs → OAuth
   Clients and add a client. Its **Identifier** must start with `zdg-` (for
   example `zdg-tellfix`), its kind **Confidential**, and its redirect URL
   `<PUBLIC_API_URL>/api/integrations/zendesk/callback`.
3. Request global OAuth for it in the Zendesk Marketplace portal
   (apps.zendesk.com). Until Zendesk approves it, only the developer account
   itself can connect.
4. Set `ZENDESK_CLIENT_ID` to the identifier and `ZENDESK_CLIENT_SECRET` to
   the client's secret on the backend, and deploy.

Status syncs both ways while "Solve tickets and resolve reports together" is
on: resolving or closing a report solves its ticket (assigning it to the
person who connected Zendesk when nobody is, since Zendesk won't solve an
unassigned ticket), and reopening the report opens the ticket again. A ticket
being solved or closed resolves the report; one reopened (new, open, pending
or on hold) reopens it. A closed ticket can't change in Zendesk any more, so
it stays closed. Saving the destination with sync on makes a webhook and a
trigger in the account, which takes a Zendesk admin's sign-in (an agent's
saves the destination without sync): the trigger fires when the status of a
ticket tagged `tellfix` changes, and calls
`<publicUrl>/webhooks/zendesk/<connection id>/<project id>` with the ticket's
id. Zendesk signs each call (`X-Zendesk-Webhook-Signature`, over the
timestamp and the body) with the webhook's own secret, which Tellfix keeps
sealed in the destination; a call more than ten minutes old is refused, and
one from an older webhook of the project (`X-Zendesk-Webhook-Id`) is taken
and dropped. Tellfix reads the ticket from Zendesk before it changes the
report. The webhook and trigger are removed when sync is turned off, the
destination is removed, its project is deleted, or Zendesk is disconnected,
each on its own, so one Zendesk refuses doesn't keep the rest. Connecting
Zendesk again checks each syncing destination's webhook and trigger, and
makes them again if an admin removed or turned them off meanwhile.

`ZENDESK_URL` points the backend at another Zendesk for every account
(default `https://<subdomain>.zendesk.com`). Development uses it for the
local fake: `pnpm -F @tellfix/backend fake:zendesk`, then
`ZENDESK_URL=http://localhost:8784`, `ZENDESK_CLIENT_ID=zdg-fake-client` and
`ZENDESK_CLIENT_SECRET=fake-zendesk-secret`. Its "Revoke access" page is at
`http://localhost:8784/admin/oauth`.

## Intercom

A Team connects an Intercom workspace by installing your Intercom app
(Settings → Destinations → Connect Intercom), and each project then files
every new report as a conversation, as though its sender had written in:
the first message is what they typed (or said), from a new lead with the
name the site passed `Tellfix.identify()`. It is never matched to a contact
the workspace already has: nothing proves who a report is from (a visitor
can call `identify()` with anyone's email), and a report mustn't read as a
known customer's message. For the same reason the lead gets the reporter's
email, so Intercom's auto-replies and a teammate's answer reach them, only
while the project sends reporter emails (a receipt or a resolution email,
Settings → General → Notifications), where a project already accepts
emailing that address. Otherwise teammates still see the email in the note
below, and nothing is sent to it.
The whole report (the page, the browser,
console errors, failed requests and links) follows as an internal note from
the teammate who connected Intercom, with the screenshot and the highlighted
region attached from their public links, so only teammates see it. The
conversation is then assigned to the team inbox the project picks, if any.
Intercom's tokens don't expire: Tellfix keeps the token sealed with
`INTEGRATIONS_ENCRYPTION_KEY` (above). Without `INTERCOM_CLIENT_ID` and
`INTERCOM_CLIENT_SECRET` the dashboard says Intercom isn't set up. When
Intercom rejects the token (the app was uninstalled), deliveries stop and the
dashboard asks to connect again. Only workspaces hosted in Intercom's US
region are supported: EU and Australian workspaces have their own API
address.

To set it up:

1. In the Intercom Developer Hub (<https://app.intercom.com/a/apps/_/developer-hub>),
   create an app in your developer workspace.
2. Under **Authentication**, turn on OAuth and add the redirect URL
   `<PUBLIC_API_URL>/api/integrations/intercom/callback`. Under its
   permissions, tick **Read and list users and companies**, **Write users and
   companies**, **Read conversations**, **Write conversations** and **Read
   admins** (Tellfix reads the teammate who connected, and the teams).
3. Under **Webhooks**, set the endpoint URL to `<PUBLIC_API_URL>/webhooks/intercom`
   and subscribe to `conversation.admin.closed`, `conversation.admin.opened`
   and `conversation.user.replied`.
4. Copy the **Client ID** and **Client secret** from Basic information into
   `INTERCOM_CLIENT_ID` and `INTERCOM_CLIENT_SECRET` on the backend, and
   deploy. While the app is private, set `INTERCOM_REVIEW_TEAM_ID` to your
   Tellfix test team's ID in the same deployment. Only that team can start
   or finish a new installation. Existing connections keep working.
5. Follow [Intercom's review instructions](https://developers.intercom.com/docs/publish-to-the-app-store/review-publish-your-app)
   for listed and unlisted apps. Once the app is public, remove
   `INTERCOM_REVIEW_TEAM_ID` to allow other teams to install it.

Status syncs both ways while "Close conversations and resolve reports
together" is on: resolving or closing a report closes its conversation, as the
teammate who connected Intercom, and reopening the report opens it again. A
teammate closing the conversation resolves the report, and reopening it, or
the customer replying (which reopens it), opens the report again; snoozed
counts as still to do. Intercom sends every workspace's events to the one
webhook address, signed with your client secret (`X-Hub-Signature`), and
Tellfix reads the conversation from Intercom before it changes the report, so
there is nothing to make or remove per destination. Intercom signs no
timestamp, so a notification whose own `created_at` is over an hour old is
dropped as a replay.

`INTERCOM_URL` points the backend at another Intercom (default
`https://app.intercom.com` for the install and `https://api.intercom.io` for
the API). Development uses it for the local fake:
`pnpm -F @tellfix/backend fake:intercom`, then
`INTERCOM_URL=http://localhost:8785`, `INTERCOM_CLIENT_ID=fake-intercom-client`
and `INTERCOM_CLIENT_SECRET=fake-intercom-secret`. Its "Uninstall" page is at
`http://localhost:8785/apps`.

## Notion

A Team connects Notion by approving your public integration (Settings →
Destinations → Connect Notion) and sharing a database with it on Notion's
screen. Each project then picks a database and maps its properties: the title
(required), optionally a status, select or checkbox property with the value
that means done and the one a new page starts as, and optionally select or
multi-select properties for the kind (Bug or Feature request) and the
importance. Every new report is filed as a page in that database, its body made
of blocks: the screenshot (sent through Notion's File Upload API, or linked as
an external image when the upload is refused, such as a free workspace's 5 MiB
cap), the user's words, the details, failed requests and console errors.
Tellfix keeps properties and options by id, so renames are fine; a deleted or
retyped property, or a deleted option, fails the delivery with a message naming
it. Tellfix talks to Notion's API version `2026-12-01`, pinned in one constant
(`NOTION_VERSION` in `packages/integrations/src/notion/client.ts`).

Notion's tokens carry no expiry: Tellfix keeps the access and refresh tokens
sealed together with `INTEGRATIONS_ENCRYPTION_KEY` (above), refreshes them
daily, and stores the new pair each time (Notion rotates both). A grant that
comes with no refresh token is kept as it is, and used until Notion rejects it. Without
`NOTION_CLIENT_ID` and `NOTION_CLIENT_SECRET` the dashboard says Notion isn't
set up. When Notion rejects the token or the refresh (the connection was
removed in Notion), deliveries stop and the dashboard asks to connect again.
Notion documents no way to revoke a token, so disconnecting in Tellfix forgets
it; remove the connection in Notion's settings too.

To set it up:

1. At <https://www.notion.so/profile/integrations>, create a **public**
   integration for any workspace. Add the redirect URL
   `<PUBLIC_API_URL>/api/integrations/notion/callback`, and give it the
   capabilities Read content, Update content and Insert content, with no user
   information.
2. Set `NOTION_CLIENT_ID` and `NOTION_CLIENT_SECRET` on the backend to its
   OAuth client id and secret, and deploy.
3. For status synced back from Notion, add a webhook subscription in the
   integration's **Webhooks** tab to `<PUBLIC_API_URL>/webhooks/notion`, with
   the event `page.properties_updated`. Notion sends a verification token to
   that address; while `NOTION_WEBHOOK_TOKEN` is unset, Tellfix writes it to
   the backend's log (`Notion sent a webhook subscription's verification
   token`). Anyone can post to that address, so expect exactly one such line
   right after you add the subscription; if there are more, delete the
   subscription and add it again. Paste the token into Notion's **Verify**
   dialog first: Notion takes only the token it sent, so a token someone else
   posted is caught there. Then set `NOTION_WEBHOOK_TOKEN` to it and deploy
   (Notion retries the events it sent in between). Until it is set, the
   Notion card in Settings says changes made in Notion don't come back yet.
   To make a new subscription later, unset `NOTION_WEBHOOK_TOKEN` first.

Status syncs both ways while "Mark pages and reports done, and not done, on
both sides" is on and a status property is mapped: resolving or closing a
report sets the page's property to the done value, and reopening it sets the
starting value (or empties a select with none, or unchecks a checkbox).
Changing the property in Notion resolves or reopens the report. Notion signs
every event with the verification token (`X-Notion-Signature`, an HMAC-SHA256
of the body); Tellfix checks it, then reads the page back, so only the mapped
property counts and late or batched events are harmless. Notion gathers a
page's edits for about a minute before sending one event (and within five
minutes at most), so a change made in Notion shows in Tellfix after a minute or
two. Notion retries failed events for about a day. A page moved to the trash
leaves its report as it is.

`NOTION_URL` points the backend at another Notion (default: Notion's own
`https://api.notion.com` and `https://www.notion.so`). Development uses it for
the local fake: `pnpm -F @tellfix/backend fake:notion`, then
`NOTION_URL=http://localhost:8803`, `NOTION_CLIENT_ID=fake-notion-client`,
`NOTION_CLIENT_SECRET=fake-notion-secret` and
`NOTION_WEBHOOK_TOKEN=secret_fake-notion-webhook`. Its "Remove connection" page
is at `http://localhost:8803/connections`, and `FAKE_NOTION_TOKEN_TTL=30` makes
every call refresh the token first.

## Monday.com

A Team connects monday.com by approving your monday app (Settings →
Destinations → Connect Monday.com), and each project then files every new
report as an item on the board it picks: in the group it picks (else the
board's top group), with feature requests in another group if you like. If a
status column is picked, with the label that means done and optionally one new
items start as, new items get that label. The report becomes the item's first
update (monday's rich text: paragraphs, bold, links and lists), and the
screenshot and other files are uploaded to that update through monday's file
endpoint; a file monday won't take is linked in a reply instead. Subitem
boards aren't offered. Tellfix talks to monday's GraphQL API version
`2026-10`, pinned in one constant (`MONDAY_API_VERSION` in
`packages/integrations/src/monday/client.ts`), and sends it as the
`API-Version` header on every call.

New monday apps sign in with OAuth 2.1, so Tellfix uses PKCE (S256) on every
sign-in and keeps the access and refresh tokens sealed together with
`INTEGRATIONS_ENCRYPTION_KEY` (above). monday's refresh tokens work once: each
refresh stores the new pair. The app asks for `me:read`, `account:read`,
`boards:read`, `boards:write`, `updates:write`, `webhooks:read` and
`webhooks:write`. Without all three of `MONDAY_CLIENT_ID`,
`MONDAY_CLIENT_SECRET` and `MONDAY_SIGNING_SECRET` the dashboard says
Monday.com isn't set up. When monday rejects the token or the refresh (the app
was uninstalled or its access revoked), deliveries stop and the dashboard asks
to connect again; reconnecting keeps the board and what was picked on it.

To set it up:

1. In monday's Developer Center (your avatar → Developers), create an app.
   Under **OAuth & Permissions**, add the redirect URL
   `<PUBLIC_API_URL>/api/integrations/monday/callback` and the scopes above.
2. From **Basic Information**, copy the Client ID, the Client Secret and the
   Signing Secret into `MONDAY_CLIENT_ID`, `MONDAY_CLIENT_SECRET` and
   `MONDAY_SIGNING_SECRET` on the backend, and deploy.
3. Before accounts other than yours can install it, make the app available
   to them from the Developer Center (a share link, or a listing; Tellfix
   needs no marketplace features).

Status syncs both ways while a status column is picked and "Mark items and
reports done, and not done, on both sides" is on: resolving or closing a report
sets the item's status to the done label, and reopening it sets the starting
label (or empties the status if none was picked). For the way back, saving the
destination adds one webhook to the board, for changes to that status column
(`change_status_column_value`), sent to
`<publicUrl>/webhooks/monday/<connection id>/<project id>`, so `publicUrl` must
be reachable from monday over HTTPS. monday checks the address with a
challenge when the webhook is made, and signs every event with a JWT in the
`Authorization` header, keyed with the app's Signing Secret; Tellfix checks it,
then reads the item's status back, so only the picked column counts and late
or repeated events are harmless. A status change Tellfix made itself isn't
bounced back. Changing the board or column, turning sync off, removing the
destination, deleting the project or disconnecting monday deletes the webhook.
monday retries a failed event every minute for 30 minutes.

`MONDAY_URL` points the backend at another monday (default: monday's own
`https://auth.monday.com`, `https://api.monday.com` and each account's
`https://<slug>.monday.com`). Development uses it for the local fake:
`pnpm -F @tellfix/backend fake:monday`, then
`MONDAY_URL=http://localhost:8804`, `MONDAY_CLIENT_ID=fake-monday-client`,
`MONDAY_CLIENT_SECRET=fake-monday-secret` and
`MONDAY_SIGNING_SECRET=fake-monday-signing-secret`. Its board pages change an
item's status (and send the signed event), its "Revoke access" page is at
`http://localhost:8804/apps`, and `FAKE_MONDAY_TOKEN_TTL=30` makes every call
refresh the token first.

## Basecamp

A Team connects Basecamp by approving your Launchpad app (Settings →
Destinations → Connect Basecamp), and each project then files every new report
as a to-do in the Basecamp 4 account, project and to-do list it picks, with
feature requests in another list if you like. Only Basecamp 4 accounts
(Launchpad's product `bc3`) are offered: Basecamp 2 and Basecamp Classic
aren't supported. The to-do's title is the report's, and its description is
the report in Basecamp's rich text (`div`, `br`, `strong`, links, lists,
`blockquote` and `pre`). The screenshot (or the highlighted crop) is uploaded
to the account first (`POST /attachments.json`) and placed in the description
with `<bc-attachment sgid="…">`; if it won't upload, or Basecamp won't take the
to-do with it, the description links the screenshot instead.

Launchpad's OAuth 2.0 has no scopes and no PKCE. Tellfix keeps the access and
refresh tokens sealed together with `INTEGRATIONS_ENCRYPTION_KEY` (above).
Access tokens last two weeks and are refreshed when they run out
(`grant_type=refresh_token`; Launchpad still takes the older `type=refresh` but
no longer recommends it). Refresh tokens can lapse or be revoked: when
Launchpad refuses one, or Basecamp rejects the token, deliveries stop and the
dashboard asks to connect again; reconnecting keeps what was picked. Every
request sends `User-Agent: Tellfix (https://tellfix.app)`, as Basecamp
requires. Basecamp allows about 50 requests per 10 seconds per account; a 429
with a short `Retry-After` is waited out and retried, twice at most.
Without both `BASECAMP_CLIENT_ID` and `BASECAMP_CLIENT_SECRET` the dashboard
says Basecamp isn't set up.

To set it up:

1. Register an integration at <https://launchpad.37signals.com/integrations>
   with the redirect URI `<PUBLIC_API_URL>/api/integrations/basecamp/callback`.
2. Copy its client id and client secret into `BASECAMP_CLIENT_ID` and
   `BASECAMP_CLIENT_SECRET` on the backend, and deploy.

Status syncs both ways while "Mark to-dos and reports done, and not done, on
both sides" is on: resolving or closing a report completes its to-do, and
reopening it uncompletes the to-do. For the way back, saving the destination
adds one webhook to the Basecamp project, for to-dos (`types: ["Todo"]`), and
`todo_completed` and `todo_uncompleted` events move the report. Basecamp signs
nothing, so the webhook's address,
`<PUBLIC_API_URL>/webhooks/basecamp/<connection id>/<project id>/<key>`, ends
in 32 random bytes made for it, of which Tellfix keeps only the SHA-256; any
other address is answered 404. Tellfix also reads the to-do back from
Basecamp before it changes a report, so a forged, late or repeated event
changes nothing, and a change Tellfix made isn't bounced back. Basecamp only
delivers to HTTPS addresses and follows no redirects, so `PUBLIC_API_URL` must
be reachable from Basecamp over HTTPS; without that the destination still
saves, without the webhook, and its card says so. Basecamp retries a failed
delivery up to ten times, then turns the webhook off; saving the destination
again, or connecting Basecamp again, makes a new one. Pausing the destination
keeps sync running. Changing the project, turning sync off, removing the destination,
deleting the project or disconnecting Basecamp deletes the webhook.

`BASECAMP_URL` points the backend at another Basecamp (default: Launchpad at
`https://launchpad.37signals.com`, the API at `https://3.basecampapi.com` and
to-dos at `https://3.basecamp.com`). Development uses it for the local fake:
`pnpm -F @tellfix/backend fake:basecamp`, then
`BASECAMP_URL=http://localhost:8807`, `BASECAMP_CLIENT_ID=fake-basecamp-client`
and `BASECAMP_CLIENT_SECRET=fake-basecamp-secret`. Its to-do pages complete
and uncomplete a to-do (and send the event), its "Revoke access" page is at
`http://localhost:8807/apps`, and `FAKE_BASECAMP_TOKEN_TTL=30` makes every call
refresh the token first.

## Wrike

A Team connects Wrike by approving your App Console app (Settings →
Destinations → Connect Wrike), choosing the Wrike account on Wrike's screen,
and each project then files every new report as a task in the space's folder
or project it picks, with feature requests in another if you like. The task's
title is the report's, and its description is the report in the HTML Wrike
keeps in descriptions (line breaks, headings, bold, italic, links with
`rel="nofollow"` and lists; Wrike has no paragraphs, `pre` or `blockquote`).
The screenshot (or the highlighted crop) is attached to the task once it
exists (`POST /tasks/<id>/attachments`, the file as the body, its name in
`X-File-Name`); if Wrike won't take the file, it is asked to fetch the public
copy (`url`), and the description links the screenshot either way. Wrike
shows only a task's own attachments as images, so the screenshot is not put
inline in the description. The report links the task's permalink.

Wrike's OAuth 2.0 asks for the `Default` scope; there is no PKCE. The token
response names the `host` of the account's data centre (`www.wrike.com`,
`app-eu.wrike.com`, …): Tellfix keeps it with the access and refresh tokens,
sealed together with `INTEGRATIONS_ENCRYPTION_KEY`, calls the API at
`https://<host>/api/v4`, and refreshes there. Only Wrike's data-centre hosts
are taken (`www.wrike.com` and `app-<region>.wrike.com`), so a token, a
refresh token or the client secret never goes anywhere else. Access tokens last an hour; every refresh hands back a new refresh
token and voids the old one, so a connection's refreshes are made one at a
time in each process, and a refresh is stored only while the connection
still holds the tokens it started from (a process that loses the race uses
the winner's). When Wrike refuses a refresh, or answers 401, deliveries stop
and the dashboard asks to connect again; reconnecting keeps what was picked.
A 429 (Wrike allows 400 requests a minute) is waited out and retried twice.
Without both `WRIKE_CLIENT_ID` and `WRIKE_CLIENT_SECRET` the dashboard says
Wrike isn't set up.

To set it up:

1. Create an app in the Wrike App Console with the redirect URI
   `<PUBLIC_API_URL>/api/integrations/wrike/callback`.
2. Copy its client id and client secret into `WRIKE_CLIENT_ID` and
   `WRIKE_CLIENT_SECRET` on the backend, and deploy.

Status syncs both ways while "Mark tasks and reports done, and not done, on
both sides" is on. A task is done when its status is in Wrike's Completed or
Cancelled group, whatever its workflow calls it. Resolving or closing a
report moves its task to its own workflow's standard Completed status (the
legacy `status=Completed` when the workflow can't be found), and reopening it
moves the task to the workflow's standard Active status. For the way back,
saving the destination adds a webhook (`events=[TaskStatusChanged]`,
`recursive`) to each folder it files into (only the outer one when one is
inside the other, as a recursive webhook covers both), all at one address,
`<PUBLIC_API_URL>/webhooks/wrike/<connection id>/<project id>/<key>`, with a
secret: HMAC-SHA256 of the address's parts keyed with
`INTEGRATIONS_ENCRYPTION_KEY`. Wrike checks the secret with a handshake while
the webhook is made (a challenge in `X-Hook-Secret`, answered with its
HMAC-SHA256 as hex), and signs every delivery (`X-Hook-Signature`,
HMAC-SHA256 of the body, checked in constant time); an unsigned or wrongly
signed one is refused. An event's task is found by its id among the
destination's reports, and read back from Wrike before it changes a report,
so a late or repeated event changes nothing, and a change Tellfix made isn't
bounced back. A paused destination still syncs, and a task completed in
Wrike sends the reporter the resolution email, once, as a dashboard Resolve
does. Wrike only delivers to ports 80 and 443, so `PUBLIC_API_URL` must be
reachable from Wrike there; without that the destination still saves, without
webhooks (they are all made or none are), and the card says sync back from Wrike isn't working yet. Wrike
suspends a webhook after three failed deliveries (or one 4xx answer other
than 408 and 429); saving the destination again, or connecting Wrike again,
turns it back on, or makes a new one if Wrike deleted it. Changing folders, turning sync
off, removing the destination, deleting the project or disconnecting Wrike
deletes the webhooks.

`WRIKE_URL` points the backend at another Wrike (default: sign-in at
`https://login.wrike.com`, the API at the host each token names). Development
uses it for the local fake: `pnpm -F @tellfix/backend fake:wrike`, then
`WRIKE_URL=http://localhost:8808`, `WRIKE_CLIENT_ID=fake-wrike-client` and
`WRIKE_CLIENT_SECRET=fake-wrike-secret`. Its task pages move a task between
its workflow's statuses (and send the signed event), its "Revoke access" and
"Suspend webhooks" page is at `http://localhost:8808/apps`, and `FAKE_WRIKE_TOKEN_TTL=30` makes every
call refresh (and rotate) the token first.

## Teamwork

A Team connects Teamwork.com (Projects) by signing in through your Developer
Portal app (Settings → Destinations → Connect Teamwork), choosing its site on
Teamwork's screen, and each project then files every new report as a task in
the task list it picks in one Teamwork project, with feature requests in
another list if you like
(`POST /projects/api/v3/tasklists/<id>/tasks.json`). The task's name is the
report's title, and its description is the report as HTML
(`descriptionContentType: "HTML"`: paragraphs, line breaks, headings, bold,
italic, links, lists and `pre`). The screenshot (or the highlighted crop) is
uploaded the way Teamwork's guide prefers: a presigned URL and a reference
(`GET /projects/api/v1/pendingfiles/presignedurl.json`), the file PUT there
(`X-Amz-Acl: public-read`, no token), and the reference attached to the task
(`POST /tasks/<id>/files.json`, `pendingFileAttachments`). If any step fails,
the description's link to the screenshot is what the task has. The report
links the task's page, `<site>/app/tasks/<id>`.

Teamwork's App Login Flow sends people to
`https://www.teamwork.com/launchpad/login` and exchanges the code at
`https://www.teamwork.com/launchpad/v1/token.json` (JSON; no scopes, no
PKCE). The token doesn't expire and there is no refresh token. The answer
names the installation and its `apiEndPoint` (`https://<site>.teamwork.com/`,
for an EU site `https://<site>.eu.teamwork.com/`, or an older site's
`https://<site>.teamworkpm.net/`): Tellfix seals the
token with that site with `INTEGRATIONS_ENCRYPTION_KEY`, and sends the token
only there, over HTTPS. A site on any other host (a custom domain, or
anything that only looks like Teamwork's, such as
`acme.teamwork.com.example`) is refused, and that sign-in fails. When Teamwork
answers 401, deliveries stop and the dashboard asks to connect again;
reconnecting keeps what was picked. A 429 (Teamwork allows a site 150 or 300
requests a minute) is waited out and retried twice when the wait is a few
seconds. Without both `TEAMWORK_CLIENT_ID` and `TEAMWORK_CLIENT_SECRET` the
dashboard says Teamwork isn't set up.

To set it up:

1. Create an app in the Teamwork Developer Portal with the redirect URI
   `<PUBLIC_API_URL>/api/integrations/teamwork/callback`.
2. Copy its client id and client secret into `TEAMWORK_CLIENT_ID` and
   `TEAMWORK_CLIENT_SECRET` on the backend, and deploy. Until Teamwork
   verifies the app, only your own Teamwork site can approve it: set
   `TEAMWORK_REVIEW_TEAM_ID` to your Tellfix test team's ID in the same
   deployment, and only that team can start or finish a new connection.
3. Ask for [verification](https://apidocs.teamwork.com/guides/teamwork/app-verification).
   Once the app is published, remove `TEAMWORK_REVIEW_TEAM_ID` to let other
   teams connect.

Status syncs both ways while "Mark tasks and reports done, and not done, on
both sides" is on. Resolving or closing a report completes its task
(`PUT /tasks/<id>/complete.json`), and reopening it reopens the task
(`uncomplete.json`), both with `fireWebhook=false`. For the way back, saving
the destination adds two version 2 webhooks to its Teamwork project
(`POST /projects/<id>/webhooks`, events `TASK.COMPLETED` and `TASK.REOPENED`)
at one address, `<PUBLIC_API_URL>/webhooks/teamwork/<connection id>/<project id>/<key>`,
with a token made for that address (HMAC-SHA256 of its parts, keyed with
`INTEGRATIONS_ENCRYPTION_KEY`; never stored). Teamwork signs every delivery
with it (`X-Projects-Signature`, HMAC-SHA256 of the body as hex); an unsigned
or wrongly signed one is refused. Tellfix finds the report by the task's id
among that destination's deliveries, and reads the task back from Teamwork
before it changes a report, so a late or repeated event changes nothing.
Webhooks need a paid Teamwork plan, turned on for the site: when Teamwork
refuses them, the destination is saved without them, Tellfix still completes
and reopens tasks, and the dashboard's card says the way back is off until
the destination is saved again. Teamwork counts only a 200 within 5 seconds
as delivered, retries a failed delivery hourly three times, then drops it,
and turns off a webhook that drops several; saving the destination again, or
connecting Teamwork again, resumes it, or makes new ones if they were
deleted. Once a day, Tellfix checks projects with status sync and webhooks
for tasks completed or reopened in the past 48 hours. This catches missed
events even if one daily run failed. Tellfix checks the task again before
moving a report and skips reports whose status changed more recently than
the task. Changing project, turning sync off, removing the destination,
deleting the project or disconnecting Teamwork deletes the webhooks.

`TEAMWORK_URL` points the backend at another Teamwork (default: sign-in at
`https://www.teamwork.com`, the API at the site each installation names).
Development uses it for the local fake: `pnpm -F @tellfix/backend fake:teamwork`,
then `TEAMWORK_URL=http://localhost:8809`,
`TEAMWORK_CLIENT_ID=fake-teamwork-client` and
`TEAMWORK_CLIENT_SECRET=fake-teamwork-secret`. Its task pages complete and
reopen a task (and send the signed event), its "Revoke access" page is at
`http://localhost:8809/apps`, and `FAKE_TEAMWORK_FREE_PLAN=1` refuses
webhooks as a plan without them does.

## Slack

A Team adds your Slack app to a workspace (Settings → Destinations → Connect
Slack), and each project then posts every new report in the channel it picks,
with feature requests in another if you like. Slack gives the app a bot token
for that workspace. It is stored, so it is sealed with
`INTEGRATIONS_ENCRYPTION_KEY` (above), and Slack needs that key as well as its
own three settings. Without the client id, the client secret and the key,
Slack answers 503 and the dashboard says it isn't set up.

The app is one you create, once:

1. At <https://api.slack.com/apps> choose **Create New App → From a
   manifest**, pick any workspace of yours to own it, and paste
   [`slack-app-manifest.yaml`](slack-app-manifest.yaml) with all three URLs
   changed to your `PUBLIC_API_URL`: the redirect URL is
   `<PUBLIC_API_URL>/api/integrations/slack/callback`, the events URL is
   `<PUBLIC_API_URL>/webhooks/slack` and the interactivity URL is
   `<PUBLIC_API_URL>/webhooks/slack/interactions`. Slack only redirects to
   HTTPS.
2. From **Basic Information → App Credentials**, set `SLACK_CLIENT_ID`,
   `SLACK_CLIENT_SECRET` and `SLACK_SIGNING_SECRET` on the backend, and deploy
   or restart it.
3. Back in Slack, open **Event Subscriptions**. If the Request URL isn't
   marked verified, press Retry: the backend can only answer Slack's check
   once it has the signing secret. The two bot events are `app_uninstalled`
   and `tokens_revoked`.
4. To let workspaces other than the one that owns the app connect, turn on
   **Manage Distribution → Activate Public Distribution**. This does not list
   the app in the Slack Marketplace.

Leave **token rotation** off (**OAuth & Permissions → Advanced token
security**): Slack doesn't let it be turned off again, a rotating token
expires in 12 hours, and Tellfix refuses an install from an app that has it.
Leave **org-wide installs** off too; Tellfix connects one workspace at a time.

The app asks for four bot scopes: `chat:write`, `chat:write.public` (post in a
public channel without being invited to it), and `channels:read` and
`groups:read` (list channels to pick from). It can't read messages. A private
channel shows up in the picker once the app is invited to it
(`/invite @Tellfix`).

A project can add **triage controls** to its Slack messages (off until you tick
them): menus that set a report's status and priority from Slack. They need
**Interactivity & Shortcuts** on in the Slack app, with
`<PUBLIC_API_URL>/webhooks/slack/interactions` as its Request URL. An app made
from an older manifest has it off, and Slack shows an error on the menus until
it is turned on; no one has to connect Slack again. Anyone in the channel who
belongs to the connected workspace can use them, with or without a Tellfix
account. People from another workspace, in a channel shared through Slack
Connect or across an Enterprise Grid, can't.

A triage change in Tellfix or from those menus updates the message in Slack
and, with **thread updates** on (the default), is noted in its thread. Public
replies to the reporter are posted there too; internal comments stay in
Tellfix. A change that comes from a tracker's sync doesn't update the message.

When someone removes the app from their workspace, Slack tells
`/webhooks/slack` and the connection and its destinations are removed.
Without `SLACK_SIGNING_SECRET` every event is refused, and a removed app is
only noticed when the next report fails: the connection then asks to be
reconnected. Disconnecting in Tellfix deletes the stored token; it doesn't
remove the app from the workspace, which is done in Slack.

`SLACK_URL` points the backend at another Slack (default
`https://slack.com`). Development uses it for the local fake:
`pnpm -F @tellfix/backend fake:slack`, then
`SLACK_URL=http://localhost:8791`, `SLACK_CLIENT_ID=fake-client-id`,
`SLACK_CLIENT_SECRET=fake-client-secret` and
`SLACK_SIGNING_SECRET=fake-signing-secret`. Its "Remove app" page is at
`/apps`; set `FAKE_SLACK_EVENTS_URL` to your backend's `/webhooks/slack` for
it to send the event.

## Linear

A Team connects a Linear workspace with OAuth (Settings → Destinations →
Connect Linear), and each project then files every new report as an issue in
the team it picks, with completing or canceling the issue in Linear resolving
or closing the report, and the other way round. Linear's tokens are stored,
sealed with `INTEGRATIONS_ENCRYPTION_KEY` (above). Creating the Linear app,
its webhook and what syncs: [`linear.md`](linear.md). `LINEAR_API_URL` points
the backend at another Linear API (default `https://api.linear.app`).

## GitLab

A Team connects gitlab.com by signing in with OAuth, or a GitLab server of its
own (GitLab 15.0 or later, at a public https address) with an access token
that has the `api` scope (Settings → Destinations → GitLab). Each project then
files every new report as an issue in the GitLab project it picks, with the
screenshot uploaded to it, and closing or reopening the issue on one side
does the same on the other, through a webhook Tellfix adds to the project
(which takes the Maintainer role). Tokens are stored sealed with
`INTEGRATIONS_ENCRYPTION_KEY` (above), which is all the token path needs.
Signing in to gitlab.com needs our OAuth application there:

1. On gitlab.com, **User settings (or a group's Settings) → Applications →
   Add new application**: name Tellfix, redirect URI
   `<PUBLIC_API_URL>/api/integrations/gitlab/callback`, Confidential, scope
   `api`.
2. Set `GITLAB_CLIENT_ID` (the Application ID) and `GITLAB_CLIENT_SECRET`.

Without them the Connect gitlab.com button is hidden and tokens still work.
`GITLAB_URL` points the sign-in at another GitLab (default
`https://gitlab.com`; development uses the local fake, `pnpm -F
@tellfix/backend fake:gitlab`). More, including the webhook and who issues
are filed as: [`gitlab.md`](gitlab.md).

## Jira

A Team connects a Jira Cloud site with your Atlassian app (Settings →
Destinations → Connect Jira), and each project then files every new report as
a Jira issue in the project it picks, with an issue type for bug reports and
one for feature requests. The screenshot and the highlighted area are
attached to the issue, the page, browser, viewport and locale go in the
Environment field when the type has one, and a remote link points back to the
report. Jira Data Center and Jira Server are not supported.

Atlassian gives Tellfix an access token, which lasts about an hour, and a
refresh token that makes the next one. Both are stored, so they are sealed
with `INTEGRATIONS_ENCRYPTION_KEY` (above), and Jira needs that key as well as
its own two settings. Without the client id, the client secret and the key,
Jira answers 503 and the dashboard says it isn't set up. Refresh tokens
rotate: each refresh retires the old one, so Tellfix saves the new pair at
once, and only over the pair it replaced, so two sends at the same time can't
lose it. A refresh token unused for 90 days, or one the person revoked, can't
be refreshed: the connection then asks to be connected again.

The app is one you create, once:

1. At <https://developer.atlassian.com/console/myapps/> create an **OAuth 2.0
   integration**.
2. Under **Permissions**, add the **Jira API** and these scopes:
   `read:jira-work`, `write:jira-work` and `manage:jira-webhook`. Tellfix also
   asks for `offline_access` when someone connects, for the refresh token;
   it isn't set in the console.
3. Under **Authorization**, set the callback URL to
   `<PUBLIC_API_URL>/api/integrations/jira/callback`
   (`https://app.tellfix.app/api/integrations/jira/callback` for
   tellfix.app).
4. Under **Distribution**, turn sharing on, with your privacy policy's URL.
   Until it is shared, only the app's owner can connect it, and Jira delivers
   webhooks only for sites the owner connected. An app Atlassian hasn't
   reviewed shows a warning on its consent screen; people can still accept.
5. From **Settings**, set `JIRA_CLIENT_ID` and `JIRA_CLIENT_SECRET` on the
   backend, and deploy or restart it.

When someone approves the app, Atlassian lists the sites the approval covers.
Each becomes a connection of its own, labelled with the site's name. Issues
are created as the person who connected, who needs permission to create
issues (and, for status sync, to transition them) in the project.

### Status sync

Status syncs both ways while a project's Jira destination has sync on (the
default):

- Moving the issue to a status in Jira's done category resolves the report. A
  resolution of Duplicate closes it as a duplicate, Won't Do or Won't Fix
  closes it as won't fix, and Cannot Reproduce closes it as not reproducible.
- Moving a done issue to a to-do or in-progress status reopens a resolved or
  closed report.
- Resolving, closing or reopening the report in Tellfix moves the issue with
  the first transition its workflow offers into done, or back to to do. When
  there is none (the account can't transition issues), or the transition's
  screen asks for a field, the issue stays where it is and the error is
  logged.

Moves within one side, such as in progress to in review, change nothing.

Jira tells Tellfix about status changes through a dynamic webhook, which the
backend registers on each connected site with the connecting person's token:
`<PUBLIC_API_URL>/webhooks/jira`, for issue updates in the projects whose
destinations sync. It is registered again whenever such a destination is
added, removed or moved to another project. Each delivery carries a JWT signed
with `JIRA_CLIENT_SECRET`, which the backend checks before it reads anything.

Jira deletes a dynamic webhook after 30 days unless it is refreshed, so the
backend runs a job once a day that refreshes every site's webhook (and
registers it again if Jira has dropped it):

- **Cloudflare Workers**: a Cron Trigger in `backend/wrangler.jsonc`
  (`0 3 * * *`) runs the Worker's `scheduled` handler.
- **Node and Docker**: the server runs it itself, once a day, while it is up.
- **Azure Functions**: a timer trigger in the same function app.

Without the job, status changes in Jira stop reaching Tellfix after 30 days;
filing issues keeps working.

`JIRA_AUTH_URL` and `JIRA_API_URL` point the backend at another Atlassian
(defaults `https://auth.atlassian.com` and `https://api.atlassian.com`), only
for the local fake: `pnpm -F @tellfix/backend fake:jira`, then
`JIRA_AUTH_URL=http://localhost:8792` and `JIRA_API_URL=http://localhost:8792`.

## Webhooks

Webhooks are on whenever `INTEGRATIONS_ENCRYPTION_KEY` is set: each endpoint's
URL and the signing secret Tellfix makes for it are sealed with it, like a
token. In a project's settings, a Team admin adds a URL under Destinations,
and every new report is POSTed to it as JSON, signed the
[Standard Webhooks](https://www.standardwebhooks.com) way. What is sent, and
how to check the signature, is at https://tellfix.app/integrations/webhooks.

A webhook only goes to a public `https://` address: not `localhost`, a
private or link-local IP, or a bare name like `n8n`, so it can't be used to
reach what runs beside Tellfix. The host name is resolved and each address
it returns is checked the same way. To send to n8n or the like on your own
network (`http://n8n:5678/webhook/...`), set `WEBHOOKS_ALLOW_PRIVATE_URLS=true`.
Leave it off on a deployment other people's Teams use. On Node the check is
made on the address each request connects to, so DNS rebinding is caught too.

## Microsoft Teams and Discord

These ride on webhooks: on whenever `INTEGRATIONS_ENCRYPTION_KEY` is set, with
no app of your own to register. A Team admin pastes the URL a channel gives
(Teams: the channel's **Workflows**, template *Send webhook alerts to a
channel*; Discord: the channel's **Integrations → Webhooks**), and a second
one for feature requests if they want them apart. The URLs are sealed with the
key, since each is all it takes to post in its channel.

Teams gets one Adaptive Card per report (under the 28 KB Teams takes), Discord
one embed, sent with `allowed_mentions` empty so nobody is pinged whatever the
end user typed. A URL must be on Power Automate's hosts
(`*.powerplatform.com`, `*.logic.azure.com`) or Discord's
(`discord.com/api/webhooks/...`), and is checked like a webhook's address.
`WEBHOOKS_ALLOW_PRIVATE_URLS=true` lifts both checks, for a relay on your own
network. When Teams answers 404 or 410 (the workflow was deleted, turned off,
or went with the person who made it), or Discord 404 or 401 (the webhook was
deleted or its URL reset), the connection stops until someone adds a new URL.
How to set each up: https://tellfix.app/integrations/microsoft-teams and
https://tellfix.app/integrations/discord.

## Failed deliveries are tried again

A report that couldn't be sent to GitHub, Azure DevOps, Slack, Microsoft
Teams, Discord or a webhook because the other side was down or slow is tried
again on its own: 1 min, 5 min, 30 min, 2 h, 5 h and 10 h later (about 18
hours), then it waits for someone to press Retry. A refusal that won't change
(a rejected token, a 404, a Teams workflow or Discord webhook that is gone)
isn't retried. A job every minute sends what is due. The Worker runs it from
the Cron Trigger in `wrangler.jsonc`, and the Node server (Docker) from a
timer, so there is nothing to set up. Azure Functions doesn't run it yet:
there, a failed delivery waits for Retry. A backend built from parts runs
`createRetryJob(deps)` every minute itself.

## Teams, invites and who can sign in

Projects belong to a Team, and everyone in the Team sees all of its projects.
The first person to create a project gets a Team with themselves as Owner.
From there, an Owner or Admin opens **Team** in the dashboard sidebar and
invites people by email as Admin or Member.

An invite is accepted only by someone signed in as the invited address, and
works once within 7 days. With `EMAIL_DRIVER=resend` (or `cloudflare` on
Workers) the invite is emailed.
Without email (the default `console` driver, which only logs), the dashboard
shows the invite link to copy and pass on by chat. Pending invites keep a
**Copy link** button too. People who sign in without the link see their
pending invites on the dashboard's home page.

An Owner or Admin can also create a shareable link. Anyone who can sign in may
use it to join as a Member, until it expires, reaches its limit or is revoked.
Removing someone from the Team revokes its links, so create a new one after.

By default anyone who can reach the dashboard can sign in and start a Team of
their own. To keep a company install to the company, set
`AUTH_ALLOWED_EMAIL_DOMAINS` to your domains, such as `acme.com,acme.io`.
Addresses on those domains can sign in. Anyone else can sign in only with an
open invite or while they are in a Team, so an outside contractor is invited
like anyone else, and removing them from every Team keeps them out. A
refused address is told to ask a team admin for an invite, and no sign-in
email is sent to it.

### Upgrading an install from before Teams

Projects and GitHub connections used to belong to the person who made them.
The upgrade gives each such person a Team named after them, with them as
Owner, and moves their projects and connections into it. Nothing changes for
them until they invite someone.

- **Postgres:** `pnpm -F @tellfix/backend db:migrate` (migrations
  0012 and 0013) does it.
- **Convex:** after `npx convex deploy`, run once:

  ```sh
  npx convex run migrations:teams '{"secret":"<TELLFIX_SERVER_SECRET>"}'
  ```

  Until it has run, the API refuses projects without a Team, and the error
  says to run it. Running it again changes nothing.

### Upgrading to several webhooks per project

Between the migration that lets a project have several webhooks and the end
of the deploy, saving a destination can fail, because the old code's
`ON CONFLICT (project_id, provider)` no longer matches a unique index once
the partial one replaces it. Reports keep flowing, so save it again once the
deploy has finished.

## Telling reporters their bug was fixed

A project's **Notifications** settings, all off until an admin turns them on,
can tell the person who sent a report that it was resolved, whichever way it
got there: the dashboard, `tellfix`, an agent over MCP, or a tracker with
status sync.

- **Email reporter when resolved** emails the address `identify()` gave or
  the widget's email field asked for, once per report, through the
  deployment's emailer (`EMAIL_DRIVER`). Each email ends with an unsubscribe
  link to `/unsubscribe/...` on the API: a proxy of your own in front of it
  must forward that path, as it does `/f/*`.
- **Show fixed notice in the widget** shows "Fixed since you reported it" the
  next time the browser that sent a bug report loads the widget. The widget
  asks `POST /ingest/fixed` with the ids of the reports it sent, so it hears
  nothing about anyone else's. It follows the bug reports sent while it is
  on; a report closed for another reason (won't fix, a duplicate) shows
  nothing.
- **Message when resolved** is the project's own words, added to the email and
  shown in the notice in place of its default.

## Keep the dashboard and the API on one site

The dashboard signs in with a cookie the API sets, and browsers block that
cookie between unrelated sites. Serve both from one site, in one of two ways:

- **From the API itself.** Copy the built dashboard next to the backend and set
  `DASHBOARD_DIR` to that folder, relative to the backend package. The API then
  answers the dashboard's pages too, on its own address, with no custom domain.
- **On two subdomains** of one domain, such as `feedback.example.com` and
  `api.feedback.example.com`.

Either way, build the dashboard with `VITE_API_URL` set to the API's address.
Also set `VITE_LEGAL_URL`: the committed `dashboard/.env.production` points the
sign-in page's "By continuing, you agree to the Terms and Privacy Policy" line
at Tellfix's own pages, which don't cover your copy. Set it to the base URL of
your own (the dashboard links `<VITE_LEGAL_URL>/terms` and `/privacy`), or to
nothing (`VITE_LEGAL_URL=`) to hide the line. The Docker build hides it unless
you set it.

Set `VITE_SUPPORT_URL` to your help page to show support links in the dashboard.
Docker hides them by default. For a build outside Docker, set `VITE_SUPPORT_URL=`
to hide the links to Tellfix support.

The dashboard sends no analytics unless it is built with `VITE_POSTHOG_KEY`
(a PostHog project key; `VITE_POSTHOG_HOST` picks the region or your own
PostHog, EU cloud by default). Tellfix's own key is not committed, so a copy
you build reports to no one. If you set one, say so in your privacy policy.

## Report history and widget branding

Without billing, the dashboard shows all stored reports. Project admins can
keep the “Powered by Tellfix” link, hide the footer, or replace it with plain
text under Settings → Widget branding. Changes take effect on page reload
with a widget that supports branding.

With billing enabled, the active owners of each team determine its history
and widget options. The longest history and most flexible branding apply
independently. Trials use Starter limits. Legacy subscriptions keep access to
all stored reports. History uses the report creation date, including the
original date on imports, and counts back calendar months in UTC. A plan
change can hide or restore reports, guest links and saved branding preferences.
It never deletes data. Files already downloaded or copied into another service
remain there.

## Keeping reports for a set time

`RETENTION_DAYS=365` deletes each report a year after it arrives, with its
screenshot, recording, replay and voice note, its activity and its delivery
records. A ticket already filed in GitHub, Azure DevOps or Slack stays there,
but its links to the report's files stop working. Unset or `0` keeps every
report forever. Every host runs it once a day: the Node server a minute after
it starts and then every 24 hours, Azure Functions on a timer at 03:30 UTC,
Cloudflare Workers on the cron in `wrangler.jsonc`.

Try it first with `RETENTION_DRY_RUN=true`, which only logs how many reports
it would delete, then remove it. `pnpm -F @tellfix/backend retention` runs it
once now with the settings in `backend/.env` (add `--dry-run` to only count).
It works with every database and file store here; a store or storage of your
own needs the `retention` module and a `delete` (below), or nothing is deleted.

The same daily run also deletes the ids Tellfix keeps of the webhooks it has
received (from Dodo and the integrations), which it uses only to skip a
delivery sent twice. Senders stop resending after a few days, so
`WEBHOOK_EVENTS_RETENTION_DAYS` (default 30) deletes ids older than that.
They are not customer data, so this runs even when `RETENTION_DAYS` is unset
or `0`; set `WEBHOOK_EVENTS_RETENTION_DAYS=0` to keep them forever.
`RETENTION_DRY_RUN=true` only counts them too. On Azure Functions the daily
timer is registered when either setting is above 0; for a local `func start`
without `AzureWebJobsStorage`, set both to 0.

## Docker with Postgres

`compose.yaml` at the repo root runs Postgres, migrations, the API and the
static dashboard behind Caddy. Its header comment lists the settings it reads.
You need `git`, `openssl` and Docker with Compose v2.

**1. Get a release.** Pick one from
[Releases](https://github.com/tellfix/tellfix/releases) and clone its tag.
`main` changes several times a day; a release doesn't.

```sh
git clone --branch <tag> --depth 1 https://github.com/tellfix/tellfix.git
cd tellfix
```

**2. Write the settings.** These are for a trial on your own machine, with
made-up data:

```sh
cat > .env <<EOF
APP_HOST=http://localhost
VITE_API_URL=http://localhost
POSTGRES_PASSWORD=$(openssl rand -hex 24)
EOF
cat > backend/.env <<EOF
AUTH_SECRET=$(openssl rand -base64 32)
PUBLIC_API_URL=http://localhost
AUTH_URL=http://localhost/api/auth
DASHBOARD_ORIGIN=http://localhost
STORAGE_DRIVER=local
EMAIL_DRIVER=console
EOF
```

`VITE_API_URL` is built into the dashboard. Without it the dashboard calls
Tellfix's cloud instead of your API, so build again after changing it.

**3. Start it**, with ports 80 and 443 free. The first build takes several
minutes.

```sh
docker compose up -d --build
```

**4. Sign in** at <http://localhost> with any email address. This setup sends
no email; the sign-in link is in the API's log:

```sh
docker compose logs api | grep magic-link
```

**5. Send a report.** Create a project, copy its key (`pk_...`) from Settings →
Install, and save this as `test-site/index.html`:

```html
<!doctype html>
<title>Test shop</title>
<h1>Test shop</h1>
<script src="http://localhost/widget.js"
        data-project="pk_..."
        data-endpoint="http://localhost/ingest"></script>
```

Serve it with `python3 -m http.server 3000 -d test-site`, open
<http://localhost:3000>, press the feedback button, take a screenshot, type what
is wrong and send it. The report is now under Reports in the dashboard.

The script tag shown in the dashboard loads `widget.js` from Tellfix's cloud.
Change its `src` to your own address, as above, to use your release's widget.

**For real use**, change these:

- **Address:** set `APP_HOST=feedback.example.com` (no `http://`) and Caddy gets
  a certificate for it, once its DNS points at this host and ports 80 and 443
  are open. Set `VITE_API_URL`, `PUBLIC_API_URL`, `AUTH_URL` and
  `DASHBOARD_ORIGIN` to match, with `https://`. If another proxy owns those
  ports, use `compose.behind-proxy.yaml`.
- **Files:** use `s3` or `r2`. `local` is for development only.
- **Sign-in:** set up email or Google, and set `AUTH_ALLOWED_EMAIL_DOMAINS`.
  Until then, anyone who can reach the dashboard and receive its sign-in email
  can start a Team.
- **Backups:** back up the database, your file store and both `.env` files.
  `docker compose down -v` deletes the database.

**To upgrade**, back up, check out the newer release's tag and run
`docker compose up -d --build` again. Every `docker compose up` runs the
`migrate` service to completion before the API starts, and a failed migration
keeps the API down, so an upgrade migrates itself.

## Azure Functions with Convex

`backend/` is already a function app: `host.json` and the `main` field in
`package.json` point the Functions host at the build of `src/azure.ts`.

1. **Convex.** Create a project in the Convex dashboard and a deploy key for
   it. From `backend/`:

   ```sh
   CONVEX_DEPLOY_KEY=<key> npx convex deploy
   CONVEX_DEPLOY_KEY=<key> npx convex env set TELLFIX_SERVER_SECRET <a long random string>
   ```

   Never set `TELLFIX_ALLOW_TEST_RESET` on this deployment: it lets the test
   suite empty every table.

2. **Function app.** Create a Linux function app on Node 22. Add the always
   required settings, plus:

   ```text
   DATABASE_DRIVER=convex
   STORAGE_DRIVER=convex
   CONVEX_URL=<the deployment URL from step 1>
   TELLFIX_SERVER_SECRET=<the same string as step 1>
   ```

3. **Deploy:**

   ```sh
   pnpm -F @tellfix/backend build
   VITE_API_URL=<PUBLIC_API_URL> pnpm -F @tellfix/dashboard build
   pnpm deploy --filter @tellfix/backend --prod --legacy out/
   # pnpm deploy skips the git-ignored builds, as in the Dockerfile.
   cp -r backend/dist backend/host.json out/
   cp -r dashboard/dist out/dashboard
   cd out && func azure functionapp publish <app name>
   ```

4. **Dashboard.** With `DASHBOARD_DIR=dashboard` in the settings, the function
   app serves the dashboard on its own address, so no Static Web App or custom
   domain is needed. To host the dashboard separately instead, put it on an
   Azure Static Web App on the same parent domain as the API.
   `staticwebapp.config.json` (copied into the build) sends deep links such as
   `/projects/<id>/issues/<id>` to the app instead of a 404.

**Upgrading.** Run `npx convex deploy` again whenever you update Tellfix,
before or with the function app: the Convex functions check every report
against `convex/validators.ts`, and an older deployment refuses fields newer
widgets send (a React component, the console and request trail), so those
reports fail to save.

**Report counts and search on existing Convex projects.** Upgrade the API and
Convex functions together because the internal report queries changed. New
projects maintain their status counts and substring index from creation.
For each existing project, run the following from `backend/` against the
deployment you upgraded, using the project ID from its dashboard URL.
Use `--prod` for the production deployment of a Convex Cloud project.

```sh
npx convex run --prod migrations:issueIndex '{"secret":"<TELLFIX_SERVER_SECRET>","projectId":"<PROJECT_ID>"}'
```

Repeat until the result says `done: true`. Each call commits one batch of up
to 64 reports and saves its progress. It is safe to interrupt, retry, and
keep accepting reports or changing their status during the backfill. Budget
for one additional search document per report plus the Convex search index.

Until a project finishes, counts and searches use bounded pages of reports.
Afterward, status and kind counts use the project counters. Search checks
indexed candidates against the full text. Short or common search terms and
other filters can still require multiple reads across the project. Each page
runs in its own transaction, so ongoing edits can be visible between pages.

**Ticket usage on existing Convex projects.** Billing usage is now summed from
a daily count per project. New projects keep those counts from creation.
Upgrade the API and Convex functions together, because the usage query's
result changed. Usage stays exact for existing projects, but is counted from
their reports, a bounded page at a time, until you run this from `backend/`
for each one:

```sh
npx convex run --prod migrations:usageBuckets '{"secret":"<TELLFIX_SERVER_SECRET>","projectId":"<PROJECT_ID>"}'
```

Repeat until the result says `done: true`. Each call counts up to 64 reports
and saves its progress. It is safe to interrupt, to run again, and to keep
accepting and deleting reports meanwhile.

**Feature vote counts on existing Convex deployments.** Each feature now
stores its number of votes. Features from before the upgrade keep working:
their votes are counted on every read until someone next votes on them. To
store the count for all of them at once, run this from `backend/` after
`npx convex deploy`:

```sh
npx convex run --prod migrations:featureVoteCounts '{"secret":"<TELLFIX_SERVER_SECRET>"}'
```

If the result says `done: false`, run it again with the `cursor` it returned
added to the arguments, until it says `done: true`. If a call reads too much
data (features with many thousands of votes), add a smaller `batchSize`, such
as `1`. It is safe to interrupt and to run again.

Run it locally first: `func start` in `backend/` after a build, with the same
settings in a git-ignored `backend/local.settings.json`, against a local Convex
deployment (`CONVEX_AGENT_MODE=anonymous npx convex dev`).

On Azure the `/ingest` response waits until transcription and ticket delivery
finish, because Azure may freeze the instance once it has responded. A
transcription is given up on after three minutes (`options.transcriptionTimeoutMs`
for a backend built from parts): the transcript is marked failed and the
ticket is sent without it.

## Cloudflare Workers with Postgres and R2

`backend/src/worker.ts` is a Workers entry, configured by
`backend/wrangler.jsonc` (Tellfix's own deployment: change the names,
IDs and hostnames for yours). One Worker serves the dashboard and `widget.js`
as static assets and the API on the same origin, the way `deploy/Caddyfile`
splits them. It reaches Postgres through Hyperdrive, with a connection per
request (a Worker may not share one between requests), and keeps files in an
R2 bucket through a binding, so there are no storage keys to manage; files are
served through the access-checked `/api/files/` route.

1. **Postgres.** Any Postgres that Hyperdrive can reach, such as Neon. Use its
   direct connection string, not a pooled one: Hyperdrive pools. Migrate it
   with `DATABASE_URL=<that string> pnpm -F @tellfix/backend db:migrate`,
   and again before each deploy whose code needs a new migration (below).
2. **Hyperdrive and R2.** From `backend/`:

   ```sh
   npx wrangler hyperdrive create brainbox --connection-string="<the same string>"
   npx wrangler r2 bucket create brainbox-files
   ```

   Put the Hyperdrive ID in `wrangler.jsonc`.
3. **Settings.** `wrangler.jsonc` sets `DATABASE_DRIVER=custom` and
   `STORAGE_DRIVER=custom` (the entry builds both) and the three URLs. Every
   other setting is a Worker secret: put them in a git-ignored JSON file and
   pass it to the first deploy, `npx wrangler deploy --secrets-file <file>`,
   or use `wrangler secret put` later. Vars and secrets reach the code as
   `process.env`, so `backend/src/env.ts` reads them as on any host.
4. **Deploy.** `pnpm -F @tellfix/backend deploy:worker` builds the
   dashboard and the widget, gathers them in `backend/.worker-assets`, and
   deploys. The `routes` in `wrangler.jsonc` attach the hostnames as custom
   domains, which needs the zone on the same Cloudflare account and no other
   DNS record on those names.

   Migrate first, every time: code that expects a column its database lacks
   fails. Tellfix's own CI does it in the `deploy-app` job, running
   `pnpm -F @tellfix/backend deploy:migrate` with the `production`
   environment's `DATABASE_URL` secret (the direct connection string) before
   `deploy:worker`, and a failed migration stops the deploy. Copy that if you
   deploy from CI. Like `deploy:worker`, it runs only from CI on main or with
   `TELLFIX_DEPLOY=by-hand`, and it refuses to start without `DATABASE_URL`
   set outright, rather than use `backend/.env`. The old code keeps serving
   until the deploy finishes, so a migration must work with it too: add a
   column in one deploy and drop the old one in a later one.
5. **Email (optional).** Cloudflare Email Sending needs no API key: turn it on
   for your domain with `npx wrangler email sending enable <domain>`, which
   adds its DNS records, then set the secrets `EMAIL_DRIVER=cloudflare` and
   `EMAIL_FROM` to an address on that domain. The `EMAIL` binding in
   `wrangler.jsonc` does the sending; any recipient needs the Workers Paid plan.

The screenshot crop is plain JavaScript and takes about a second of CPU on a
large shot, so use the Workers Paid plan: Free stops a request at 10 ms.
Run it locally with `pnpm -F @tellfix/backend dev:worker`, with
the secrets in a git-ignored `backend/.dev.vars` and
`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` set to a local
Postgres.

## Pointing the widget at your install

Create a project in your dashboard, then give the widget your API and the
project's key:

```ts
import { init } from "@tellfix/web";

init({ projectKey: "pk_...", endpoint: "https://api.feedback.example.com/ingest" });
```

In React, `endpoint` is the same prop on `<Tellfix />`, from
`@tellfix/web/react`. Leave it out and reports go to Tellfix's own
cloud.

## Build your own backend from parts

The backend is also a library. `createApp()` builds the same Hono app the
shipped entries run, from parts you hand it instead of environment variables,
so you can bring your own database, file store, email, transcription or host
without editing the backend:

```ts
// my-backend.ts
import { serve } from "@hono/node-server";
import { createApp, groqTranscriber, S3Storage } from "@tellfix/backend";

import { createMongoStore } from "./mongo-store.ts";

const app = createApp({
  store: createMongoStore(process.env.MONGODB_URL ?? ""),
  storage: new S3Storage({ bucket: "feedback", region: "eu-west-1" }),
  transcriber: groqTranscriber({ apiKey: process.env.GROQ_API_KEY ?? "" }),
  auth: { allowedEmailDomains: ["acme.com"] },
  options: {
    secret: process.env.AUTH_SECRET ?? "",
    publicUrl: "https://feedback-api.acme.com",
    dashboardOrigin: "https://feedback.acme.com",
  },
});

serve({ fetch: app.fetch, port: 8787 });
```

Only `store`, `storage` and `options` are required. Each part you leave out
turns its feature off:

| Part | Without it |
|---|---|
| `emailer` (any `Emailer`: `ResendEmailer`, or your own for SES or SMTP) | Emails are logged, not sent. Invites show a link to pass on by hand. |
| `transcriber` (`groqTranscriber`, `openaiTranscriber`, `aiSdkTranscriber`, or your own `Transcriber`) | Voice notes and recordings arrive without a transcript. |
| `integrations` (`github` for your GitHub App, `azureDevops` with an encryption key) | Those trackers answer 503 and the dashboard says they aren't set up. |
| `auth` (Google sign-in, email mode, allowed domains) | No dashboard API: the app receives reports, serves file links and runs webhooks, nothing more. Auth.js reads `AUTH_URL` from the environment if it is set. |
| `billing` (Dodo Payments settings) | No paywall. Given, but without an API key and every product id, no paywall either. |

### Your own store

A `Store` (`backend/src/store/types.ts`) is a small required core, `projects`
and `issues`, which is all ingest and reading reports need. Everything else is
an optional module, each its own interface, and the app serves only the
modules your store has:

| Module | What it adds | Without it |
|---|---|---|
| `auth` | Accounts and sign-in (the Auth.js adapter, sign-in codes) | No dashboard API |
| `teams` | Teams, members and invites | Everyone who signs in shares every project |
| `triage` | Status, priority, close reason and the activity log | Reports keep the status they arrived with |
| `features` | Features and the requests attached to them | No features |
| `integrations` | Connections, destinations and deliveries | Reports go nowhere else |
| `billing` | Subscriptions from Dodo's webhooks | No paywall |
| `waitlist` | The marketing site's early-access list | No `/waitlist` |
| `tokens` | API tokens, `tellfix login` and the MCP server at `/mcp` (needs `auth`) | No CLI or MCP server, and the API takes the dashboard's session only |
| `reviewLinks` | Review links and link-only widgets ([review-links.md](review-links.md)) | No review links; every widget shows |
| `shares` | Revocable guest links to one report, at `/share/:token`; the guest's files come through the link too, so they stop when it is revoked or expires. Read-only unless the link allows guest comments (off by default, and needs `collaboration`): then anyone with it reads the report's public comments and can post, with limits per address, per link and per report | No Share button on a report |
| `retention` | Finding and deleting reports older than `RETENTION_DAYS`, and webhook ids older than `WEBHOOK_EVENTS_RETENTION_DAYS` | Reports and webhook ids are kept forever, whatever those say |

So a store can start with the core alone and grow. Without `teams`, everyone
who can sign in owns every project, so `createApp` refuses to start unless
`auth.allowedEmailDomains` limits who that is. `GET /api/me` lists the
modules this backend has, and the dashboard hides what needs the others: no
Features page without `features` (feature requests then show among the
reports), no status tabs or triage controls without `triage`, no destinations
without `integrations`, no Team page or invites without `teams`.

`createPostgresStore(connectPostgres(url))` and
`createConvexStore(createConvexCaller(url, secret))` are the two stores this
repo ships, with every module. `createMemoryStore()` is the core alone, kept
in memory: the reference for a store of your own, and a backend with no
database at all that receives reports and hands them to your own code
(`createApp` returns a Hono app, so add routes to it), forgetting them on
restart.

### Proving your store

A store is done when it passes the conformance suite, which runs against the
store directly and checks the core plus every module the store has:

```ts
// mongo-store.test.ts (vitest)
import { describeStoreConformance } from "@tellfix/backend/testing";

import { createMongoStore } from "./mongo-store.ts";

const store = createMongoStore(process.env.MONGODB_URL ?? "");
describeStoreConformance("Mongo", { store: () => store, reset: () => store.dropEverything() });
```

`reset` empties the store before each test; leave it out and each test only
reads back what it wrote. Postgres, Convex and the in-memory store run the
same suite in this repo; Convex runs it in-process with `convex-test` on every
`pnpm verify`, so no deployment is needed.

The stores keep the same fields. A field added to the shared report types,
the wire schema (`packages/server/src/schema.ts`) or the Postgres schema goes
into `backend/convex/validators.ts` (and `convex/schema.ts` for a column) in
the same change, optional where it is optional; `backend/src/db/convex-parity.test.ts`
fails until it does, naming the field. A file store that hands out its own URLs, as
S3 does, only needs `put` and `presignGet`; one that serves files through the
API instead also implements `read`, and the file routes stream from it. A
`delete` lets `RETENTION_DAYS` remove old reports' files.

### Without a new entry

The shipped Node and Azure Functions entries run `createApp(fromEnv())`, while
custom entries (such as the Cloudflare Workers entry in `src/worker.ts`) can
set `DATABASE_DRIVER=custom` / `STORAGE_DRIVER=custom`, spread `...fromEnv()`,
and pass their own `store`, `storage`, or `emailer` directly to `createApp()`.
To ship a new built-in driver option in this repo instead, add it to
`src/env.ts`, map it in `src/from-env.ts`, and add it to the driver switch
beside the others.
