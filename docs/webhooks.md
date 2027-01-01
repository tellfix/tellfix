# Webhooks: research, spec and plan

Outgoing webhooks let a Customer send every Tellfix report to Zapier, n8n,
Make, Pipedream or their own server, and from there to anything we don't
integrate with (Jira, Linear, Trello, a spreadsheet, email). This document
covers how the automation tools take a webhook, what Tellfix shipped first
(phase 1), what phase 2 added (status events, several endpoints, secret
rotation), and what comes after.

Customer-facing docs: https://tellfix.app/integrations/webhooks, with
step-by-step guides at https://tellfix.app/integrations/zapier,
https://tellfix.app/integrations/n8n and https://tellfix.app/integrations/make.
Self-hosting: `docs/self-hosting.md`.

## 1. Research (December 2026)

### What the design follows from

- **"Created" ships first.** Status change and comments follow later.
- **Signing follows [Standard Webhooks](https://www.standardwebhooks.com)**,
  which is what any library verifies without custom code.
- **The retry policy is written down** (Delivery rules, below), so a receiver
  knows what a failed delivery costs it.
- **Webhooks come with every integration**, on every plan.
- **A generic webhook has to work alone.** Zapier, n8n and Make all take one,
  so the native apps can wait (Later, below).

### How the automation tools take a webhook

- **Zapier Catch Hook:**
  - Accepts any JSON POST and answers 200.
  - A top-level array fires the Zap once per element, so always send one
    object.
  - Arrays of objects become awkward "line items".
  - Learns fields from a sample request, so the dashboard needs a test-send
    button.
  - Can't verify a signature without a Code step.
  - Answers 404 for a Zap that is off or deleted, though for up to a few
    hours after it's turned off the URL still answers 200 (Zapier's help,
    checked December 6 2026). Turning the Zap back on keeps the URL.
  - Needs a paid Zapier plan.
- **n8n Webhook node:**
  - Its Test URL only works while the editor listens; its Production URL only
    works once the workflow is published (current n8n says Publish, not
    Activate). Customers paste the wrong one.
  - Data arrives under `body`.
  - No built-in HMAC check.
- **Make Custom webhook:**
  - Learns the data structure from the first request, so a sample matters.
  - Answers 410 once the hook hasn't been connected to any scenario for 5 days.
  - Payloads up to 5 MB.
- **Pipedream:** answers 200 by default, and returns 413 above 512 KB.

What the design takes from this:

- Send one flat-ish JSON object per event.
- Use the same keys in every payload.
- Send links, not file contents.
- Include a test send.
- Treat 410 as "stop".

### Standard Webhooks, in brief

- **Headers:**
  - `webhook-id`: the same on every retry, so the receiver can use it as an
    idempotency key.
  - `webhook-timestamp`: unix seconds.
  - `webhook-signature`: `v1,<base64 HMAC-SHA256 of "id.timestamp.body">`.
- **Secret:** `whsec_` followed by 24 to 64 random bytes, base64.
- **Envelope:** `{type, timestamp, data}`.
- **Delivery rules:**
  - Only 2xx is success.
  - Don't follow redirects.
  - 410 disables the endpoint.
- **Retries:** a recommended schedule of about 3 days with backoff.

## 2. Phase 1: what shipped first

A webhook is a fourth destination beside GitHub, Azure DevOps and Slack. It
reuses everything those have:

- Team-level connections.
- One destination per project (several since phase 2).
- The delivery log on each report, with Retry.
- Pause.
- "Send a test report".
- The idempotent claim, so a report is never sent twice at once.

### Model

| Piece | For a webhook |
|---|---|
| Provider | `webhook` |
| Connection | One endpoint. `auth: "secret"`, `externalId: wh_<uuid>` (each URL added is its own endpoint), `label: host/…last4`, or just the host when the path is under 16 characters |
| Credentials | `{url, secret}` as JSON, sealed with `INTEGRATIONS_ENCRYPTION_KEY` (AES-256-GCM, bound to the connection). A Zapier or Make URL is as good as a key to the automation, so it's kept like a token |
| Destination config | `{}`: the connection is the endpoint. Phase 2 adds `events` |
| Delivery | `externalId` is the message id (`msg_<issueId>`); no `externalUrl` |

No database migration: `provider` and `auth` are text columns. The Convex
validators take the new literals.

### API

| Route | Who | What |
|---|---|---|
| `POST /api/integrations/webhook {teamId, url}` | Team admin | Checks the URL, makes a `whsec_` secret, saves the connection. Answers `201 {connection, endpoint}` |
| `GET /api/integrations/connections/:id/webhook` | Team admin | `{url, secret}`. Members see only the label |
| `PUT /api/projects/:id/destinations/webhook {connectionId, enabled}` | Project admin | Sends the project's reports there |
| `POST /api/projects/:id/destinations/webhook/test` | Project admin | Sends a made-up report with `"test": true` |
| `GET /api/integrations` | Member | Adds `webhook: {available}` |

Without `INTEGRATIONS_ENCRYPTION_KEY`, the webhook routes answer 503 and the
dashboard says webhooks aren't set up.

### Payload

`type: "issue.created"`, an ISO `timestamp`, and `data`. Every key is always
present (null when empty), so field mappings in Zapier and Make don't
break. The fields:

- `id`, `test`, `projectId`, `kind`, `importance`
- `title` and `markdown`: the same rendering as the GitHub issue, ready to
  paste into another tracker.
- `text`, `transcript`, `createdAt`
- `platform`: `web`, `ios` or `android`.
- `page {url, title}`. From an app, the screen: `title` is its name and
  `url` a deep link, or empty.
- `reporter {id, name, email, phone}`
- `fields`: the host app's `setFields()` values and the reporter's answers to
  the project's widget form fields, as a label-to-value object, not an array.
  An answer whose label the host app also sends arrives as `"Label (form)"`.
- `browser {userAgent, language, timezone, viewport, devicePixelRatio}`.
  Kept on a report from an app too, so a receiver built for web reports
  keeps working: `userAgent` is the SDK's own line, `viewport` the window
  in points (iOS) or dp (Android).
- `app {id, name, version, build}` and
  `device {model, manufacturer, osName, osVersion, orientation, network}`:
  null on a web report. Inside them, what the SDK left out is null.
- `selector`, `consoleErrors`
- `console` and `requests`: the page's recent console messages
  (`{at, level, text, repeats?}`) and requests
  (`{at, method, url, status?, ms?, failed?}`), `at` in epoch milliseconds.
  Empty from a widget older than them, or with them turned off.
- `slowInteractions`: the clicks and key presses the page took 200 ms or
  more to answer, `{at, type, target?, ms}` (`type` is `click` or
  `keypress`, `target` the element's CSS path), oldest first. Empty from a
  widget older than it, from Safari, or with it turned off.
- `steps`: what the user did before the report, from a native app:
  `{at, text}`, oldest first, `at` in milliseconds from the first step,
  `text` worded as `tellfix issue view` words it (`tapped the "Pay now"
  button`). Empty on a web report, whose steps are in its session replay.
- `crash`: from a native app after a crash, ANR or hang,
  `{kind, at, reason, exception?, signal?, appVersion, build, stackHead,
  stackLines}`: `at` in milliseconds before the report, `stackHead` the
  stack's first 30 lines (raw: unsymbolicated on iOS, possibly obfuscated on
  Android), `stackLines` how many the whole stack has. Null otherwise. The
  whole stack is in Tellfix.
- `sentry`: null unless the page ran Sentry. Otherwise
  `{eventId, replayId, traceId, org, orgId, projectId, links {event, replay, trace}, event}`,
  every key present and null when unknown. `org` is the Sentry organization's
  slug (from the project's settings or its Sentry connection); the links need
  it. `event` is what the Team's Sentry connection read of the error:
  `{title, culprit?, level?, release?, environment?, issueId?, issueUrl?, project?, frames: [{file, function?, line?, column?}]}`.
- `links {dashboard, screenshot, crop, audio, video}`: the report in the
  dashboard, and its files as links that need no session, as Slack gets.
  The session replay has no link: it stays behind the sign-in, so a receiver
  that wants the steps the user took reads them with `tellfix issue view <id>`
  or the API.

Headers: `content-type: application/json`, `user-agent: Tellfix-Webhooks/1.0`,
and the three `webhook-*` headers. The signature matches the reference vector
in the Standard Webhooks spec. A backend test also verifies a delivery with
the `standardwebhooks` library itself.

### Delivery rules

- **Timeout:** 8 seconds per attempt. Workers keep the background work alive
  for about 30 s after the response, and a report's destinations share that
  time. Webhooks go last, after the trackers, so a slow receiver can't
  starve them.
- **Retry:** a network error, a 429 or a 5xx is tried once more after 1 s,
  with the same `webhook-id`. A timeout is not retried, since a second one
  would take as long again. Anything else fails at once.
- **Failed deliveries:** recorded on the report with the receiver's status and
  the first 200 characters of its answer. Retry in the dashboard (or
  `tellfix issue send <id> --to webhook`) sends it again with the same id.
- **Scheduled retries (#327, every destination, not only webhooks):** a
  failure that may pass (no answer, a 5xx, 403, 408, 409, 425 or 429) is
  tried again 1 min, 5 min, 30 min, 2 h, 5 h and 10 h later, each step
  ±10% jitter, about 18 hours in all, with the same `webhook-id`. A
  `retry-after` on a 429 or 503 is waited out when it is longer than the step
  (up to a day). Any other 4xx, a redirect, or the end of the schedule leaves
  the delivery failed for good until someone presses Retry, which starts the
  schedule over. The report says "Trying again in 5 min" meanwhile. A job
  every minute sends what is due: `backend/src/integrations/retry.ts`, run by
  the Worker's Cron Trigger and a timer in the Node server; the schedule is in
  `backend/src/store/delivery-rules.ts`.
- **Redirects:** not followed (`redirect: "manual"`). The error names where
  the redirect pointed.
- **410:** marks the connection `needs_reauth`. Sends stop, and the card says
  the URL is gone, until the endpoint is removed and the new URL added.
  A 401 does not stop it: a webhook has no token of ours to reconnect.
- **Paused:** nothing is sent. Reports still arrive in the inbox.
- **Failing endpoints (#413):** see "Failure emails and automatic pause"
  below.

### SSRF guard

Checked when the URL is saved and again before every send:

- `https://` only.
- No credentials in the URL.
- No `localhost` or `*.localhost`, `.local`, `.internal`, `.home.arpa` or
  `.lan`.
- No single-label hosts (`db`, `n8n`).
- No IPv4 in 0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12,
  192.0.0/24, 192.0.2/24, 192.168/16, 198.18/15 or 224/4 and above. The URL
  parser has already normalised hex and short forms.
- No IPv6 `::`, `::1`, fc00::/7, fe80::/10 or ff00::/8, and no private IPv4
  hidden in an IPv6 form: IPv4-compatible, IPv4-mapped, NAT64 (64:ff9b::/96)
  or 6to4 (2002::/16).
- Maximum length 2000.

`WEBHOOKS_ALLOW_PRIVATE_URLS=true` lifts all of this and also allows `http`.
It is meant for a self-hosted Tellfix sending to n8n on its own network.

The host name is also resolved (`node:dns`, when the save happens and
before each send), and every address it returns gets the same check, so a
public name pointing at a private address is refused. A name that won't
resolve passes, since the send would fail anyway. On Node the request
itself goes through `pinnedFetch` (`backend/src/integrations/webhook-fetch.ts`).
It checks the addresses inside the socket's own DNS lookup, so the address
it connects to is one that passed, and a name that answers the check with a
public address and the request with a private one (DNS rebinding) is still
refused. TLS still verifies the certificate for the host name. On Cloudflare
Workers, where tellfix.app runs, `node:http` ignores a custom lookup, but
requests leave over the public internet and can't reach a private network.

### Dashboard

Settings → Destinations → **Webhook**:

- **Add:** "Add webhook", paste a URL, then "Send reports here". This creates
  the connection, saves the destination, and shows the URL and signing secret
  right away, each with a Copy button.
- **Saved:**
  - "Webhook host/…last4" with its state (Sending, Paused, or URL gone).
  - Show URL and signing secret.
  - Send every new report (pause).
  - Send a test report (shows its message id).
  - Remove: deletes the endpoint, its sealed URL and secret, and the
    destination.
- **On the report:** the delivery shows as "Sent to webhook", or
  "Webhook: <the receiver's answer>" with Retry.

### Proof

- `packages/integrations/src/webhook/webhook.test.ts`:
  - The payload.
  - Signing: the Standard Webhooks reference vector, and the format of a new
    secret.
  - Retry once on 5xx, network error and 429; no retry on 4xx.
  - Redirects not followed.
  - The URL guard (20 refused shapes).
- `backend/test/webhooks-out.int.test.ts`:
  - Add, label and sealing.
  - Admin-only reveal.
  - Refused URLs, and 503 without the key.
  - A report from `/ingest` verified with the `standardwebhooks` library.
  - Test send.
  - 404 recorded, then Retry with the same id.
  - 410 stops; 401 doesn't.
  - Paused sends nothing.
- `e2e/tests/webhook.spec.ts`: a person adds a webhook in the real dashboard
  and sends a test. A report from `/ingest` reaches a local receiver with a
  valid signature, then the person pauses and removes it.
- The site's own tests: the sample payload on the public page is what
  `webhookPayload()` makes.

## 3. Phase 2: built (#277)

Phase 2 adds status events, several endpoints per project and secret
rotation. Scheduled retries, the first item of the original phase 2 plan,
are their own change (#327, for every destination). Comment events wait for
comments on reports, which Tellfix doesn't have yet.

### Events

| Event | Sent when | `data` |
|---|---|---|
| `issue.created` | A report arrives (phase 1) | The report |
| `issue.status_changed` | A report's status moves | The report as it is now, plus `change` |
| `feature.status_changed` | A feature on the board moves | The feature, plus `change` |

- `change` for a report is `{from, to, closeReason, actor}`: `closeReason` is
  null unless `to` is `closed`; `actor` is `{type: "user", id, name}` (name,
  else email, as the activity log shows it), `{type: "github", id: null,
  name: "GitHub"}`, `{type: "azure-devops", id: null, name: "Azure
  DevOps"}`, `{type: "linear", id: null, name: "Linear"}`,
  `{type: "shortcut", id: null, name: "Shortcut"}`, `{type: "gitlab", id:
  null, name: "GitLab"}`, `{type: "jira", id: null, name: "Jira"}`,
  `{type: "clickup", id: null, name: "ClickUp"}`, `{type: "trello", id:
  null, name: "Trello"}`, `{type: "asana", id: null, name: "Asana"}`,
  `{type: "notion", id: null, name: "Notion"}`, `{type: "zendesk", id: null,
  name: "Zendesk"}`, `{type: "intercom", id: null, name: "Intercom"}`,
  `{type: "monday", id: null, name: "Monday.com"}`,
  `{type: "basecamp", id: null, name: "Basecamp"}`,
  `{type: "wrike", id: null, name: "Wrike"}` or
  `{type: "teamwork", id: null, name: "Teamwork"}`.
- `change` for a feature is `{from, to, actor}`. The feature is `{id,
  projectId, title, description, status, requestCount, createdAt, updatedAt,
  links: {dashboard}}`.
- **Every path fires them.** `issue.status_changed` is sent after
  `triage.apply` from the single and bulk `PATCH /api/issues` (which the
  dashboard, the CLI and the MCP `update_issues` tool all use), and from the
  GitHub, Linear, Shortcut and Jira two-way syncs (`pullStatusFromGithub`,
  `pullStatusFromLinear`, `pullStatusFromShortcut` and `pullStatusFromJira`
  return the move; their webhook routes send it after answering). A bulk change sends one event per
  report that moved. A priority change, or a status set to what it already
  was, sends nothing. `feature.status_changed` is sent from `PATCH
  /api/features/:id` when the status changes.
- **To whom.** Every webhook of the project that picked the event and isn't
  paused, whether or not the report was ever sent there.
- **Message id.** `issue.created` keeps `msg_<issueId>`. Every other event is
  `msg_<eventId>`, a random id per event, the same at each endpoint.
- **Delivery.** The same request as a report: 8 s timeout, one retry in place
  after 1 s for a network error, 429 or 5xx, and a 410 marks the endpoint
  gone. Up to 6 at a time (Workers allows 6 open connections per request).
  Not stored: a failure is logged. Giving them scheduled retries needs a
  `webhook_messages` table keyed on `(destination_id, event_id)` and #327's
  schedule; see section 4.

**Each endpoint picks its events.** The destination's config is
`{events?: WebhookEventType[]}` (no migration: `config` is JSON). Absent
means `["issue.created"]`, which is every webhook saved before phase 2, so an
existing Zap never receives a new shape. `PUT .../destinations/webhook`
without `config.events` keeps what the endpoint has. An endpoint without
`issue.created` gets no deliveries for new reports (`deliverIssue` skips it).

### Several endpoints per project

- `project_destinations` was unique on `(project_id, provider)`. Migration
  `0025_webhooks_phase_2` makes that a partial index (`provider <>
  'webhook'`) and adds a unique `(project_id, connection_id)` for `provider =
  'webhook'`. Trackers stay one per project. The Convex store does the same
  in `saveDestination`.
- At most 5 per project (`MAX_WEBHOOKS_PER_PROJECT`): a sixth answers 409
  `webhook_limit`.
- `deliverIssue` sends trackers one at a time, then every webhook at once, so
  a slow receiver can't hold up the others.
- Each endpoint has its own events, pause, test send and delivery on the
  report. Deliveries carry `destinationId`, so the report page names the
  endpoint ("Sent to webhook hooks.zapier.com/…cdef") when a project has
  several, and Retry sends to that one (`POST /api/issues/:id/deliveries
  {provider, destinationId}`).
- `GET /api/projects/:id/destinations` adds each connection's `label`.
  `POST .../destinations/webhook/test {connectionId}` tests one endpoint, and
  `DELETE .../destinations/webhook?connectionId=` removes one; without them
  they act on the first, and on all, as before.

### Secret rotation

- `POST /api/integrations/connections/:id/webhook/roll` (Team admins) makes a
  new `whsec_` secret and keeps the current one as `previousSecret` until
  `previousSecretUntil`, 24 hours later. Answers the endpoint as `GET
  .../webhook` now shows it: `{url, secret, previousSecret?,
  previousSecretUntil?}`. A connection whose URL is gone (410) answers 409.
- Both live in the sealed credentials JSON, so no migration. Once the overlap
  is over, the old secret is neither used nor shown; the next roll
  overwrites it. Rolling again during an overlap keeps only the secret in use
  at that moment.
- While the overlap lasts, `webhook-signature` carries `v1,<new> v1,<old>`,
  space-separated, as the Standard Webhooks spec allows. Its libraries, and
  the n8n Code node on the n8n guide, accept the request with either secret.

### Dashboard

Settings → Destinations → Webhook is a list: each endpoint shows its label
and state, Show URL and signing secret, Roll secret (with the old secret and
the time it stops signing), three event checkboxes (New reports, Report status
changes, Feature status changes), Send every new report (pause), Send a test
report and Remove. "Add another webhook" adds the next, up to 5.

### Proof

- `packages/integrations/src/webhook/webhook.test.ts`: an event sent under
  its own message id; the status payload is `issue.created`'s data plus
  `change`; the feature payload; the default events; both signatures during
  the overlap, the new one first, and only the new one at its end; the
  24-hour roll, and a second roll dropping the oldest.
- `backend/test/webhooks-out.int.test.ts`: two endpoints each get a report
  with their own secret and delivery, and Retry reaches one; labels, test and
  remove per endpoint; pausing one; the cap of 5; default and kept events;
  unknown or empty events refused; no report to an endpoint without
  `issue.created`; `issue.status_changed` from the single and bulk `PATCH`
  (one per report that moved, none while paused, one message id across
  endpoints) and from the GitHub sync; `feature.status_changed`; rolling
  (both secrets verify with the `standardwebhooks` library, admins only, not
  for a 410'd endpoint).
- `backend/src/testing/store-conformance.ts` (Postgres and Convex): several
  webhooks per project, each replaced and removed on its own, beside one
  tracker.
- `e2e/tests/webhook.spec.ts`: a second endpoint for status changes only;
  resolving the report reaches it and not the first; rolling the first's
  secret signs a test with both.
- The site's own tests: the status event samples on the public page are
  what the builders make, and the n8n Code node accepts a
  rolled request with either secret.

## 3a. Failure emails and automatic pause (#413)

The last part of #277's first scope item, built on #327's schedule.

- **What counts.** Every event's delivery to a webhook once it is final:
  sent, or failed for good. A report (`issue.created`) fails for good on a
  4xx other than 403, 408, 409, 425 and 429, a redirect, a 410, or the end
  of the retry schedule; a failure that still has a step of the schedule
  left doesn't count. A status event (`issue.status_changed`,
  `feature.status_changed`) has no schedule, so its one send, with the
  in-place retry, is final either way (#419). Reports and status events
  share one count: a failed status event adds to a run of failed reports,
  and a status event sent starts it over. A test send doesn't count, nor
  does a retry the job couldn't make because the report couldn't be looked
  up. Counted in `deliverIssue` (`backend/src/integrations/dispatch.ts`) and
  `send` (`backend/src/integrations/webhook-events.ts`) through
  `noteWebhookReport` (`backend/src/integrations/webhook-health.ts`). A
  bulk status change stops sending to an endpoint once its failures pause it.
- **The count.** Each destination keeps `failureStreak`, the events in a
  row that failed for good. An event sent sets it back to 0, including a
  Retry by hand that gets through. The rules are pure
  (`backend/src/store/webhook-health.ts`) and every store applies them in
  one atomic step (`recordWebhookOutcome`).
- **Email.** On a failure for good, the Team's owners and admins get an email
  through the deployment's emailer (Resend or Cloudflare; the console driver
  logs it): the endpoint's host (never the full URL, which is as good as a
  key), the project, how many events in a row failed, the last error (300
  characters at most), and a link to the project's settings. At most once a
  day per endpoint: `claimFailureAlert` stamps `failureAlertAt` only when the
  last stamp is a day old, in one atomic step, so two failures at once send
  one. Pausing always emails, even inside that day, so nobody misses a pause.
- **Automatic pause.** When `failureStreak` reaches `WEBHOOK_AUTO_PAUSE_AFTER`
  (default 20, `0` turns it off; anything that isn't a whole number reads as
  20), the destination is paused (`enabled` false, the existing pause: no new
  deliveries, no scheduled retries) and `autoPaused {at, failures,
  lastError}` is recorded. An endpoint a person paused is never marked
  paused automatically.
- **Resume.** Saving the destination enabled again (`PUT
  .../destinations/webhook {enabled: true}`, the card's Resume button) sets
  `failureStreak` back to 0 and clears `autoPaused`. Any other save keeps
  both.
- **Dashboard.** `GET /api/projects/:id/destinations` adds `autoPaused` to
  such a webhook. Its card shows "Paused automatically" as its state, and a
  notice, "Paused automatically after 20 failed deliveries", with when, the
  last error and a Resume button.
- **Storage.** Migration `0029_webhook_auto_pause` adds `failure_streak`,
  `auto_paused_at`, `auto_paused_failures`, `auto_paused_error` and
  `failure_alert_at` to `project_destinations`. A column, not the `config`
  JSON, so the count can be locked and changed in one step while several
  reports fail at once. Convex: the same as optional fields of
  `destinations` (read as 0 and null when absent), with `recordWebhookOutcome`
  and `claimFailureAlert` mutations. The memory store has no integrations
  module, so it has nothing to count.

### Proof

- `backend/src/store/webhook-health.test.ts`: the count, the pause at the
  limit, 0 never pausing, an endpoint paused already, Resume, the one-a-day
  throttle and `WEBHOOK_AUTO_PAUSE_AFTER` parsing.
- `backend/src/email/templates/webhook-failing.test.ts`: what the email says,
  escaping, the error shortened.
- `backend/test/webhook-health.int.test.ts`: owners and admins (not members)
  emailed once a day per endpoint; a failure that will be retried not
  counted; a report sent starting over; paused after 3 (the test's limit),
  the pause emailed and listed, nothing sent while paused, Resume starting
  over. Status events (#419): one run counting a report, an
  `issue.status_changed` and a `feature.status_changed`, then neither status
  event sent while paused; a status event sent starting over; an endpoint
  taking only status events paused and its admins emailed, a bulk change
  cut short; a test send not counted.
- `backend/src/testing/store-conformance.ts` (Postgres and Convex): the
  count, the pause and Resume; the one-a-day stamp per endpoint.
- `dashboard/src/lib/integrations.test.ts`: the notice's text.

## 4. Later

In rough order of value:

1. **Scheduled retries for status events.** Built for every destination
   (#327, "Delivery rules" above) and used by `issue.created`; the email and
   the automatic pause after the last failure are section 3a. Status events
   would join the schedule through a `webhook_messages` table keyed on
   `(destination_id, event_id)`, rebuilt from the stored `change` on each
   attempt. They already count toward the pause (#419), once per send.
2. **`issue.comment_created`**, once reports have comments.
3. **A per-plan or per-endpoint pause limit.** Today one deployment-wide
   `WEBHOOK_AUTO_PAUSE_AFTER`.
4. **A custom header per endpoint** (e.g. `Authorization: Bearer …`).
   n8n's Header Auth and Pipedream's token check it more easily than an HMAC.
5. **An attempt log per endpoint.** Each attempt's status, latency and first
   1 KB of the response, with replay. Today the report shows its last outcome.
6. **Native Zapier, Make and n8n apps** (REST Hooks: subscribe/unsubscribe),
   once there are enough users to justify a listing.
7. **Asymmetric signatures** (`v2a`, ed25519) and static egress IPs for
   allow-lists. Only on demand.

Not planned: payload templates or field filters (the tools already map
fields), and sending files inline (links keep payloads under Pipedream's
512 KB limit).
