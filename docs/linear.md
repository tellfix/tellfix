# Linear

Tellfix files every new report as a Linear issue, in the team a project
picks, and keeps the two statuses in step. Customer-facing docs:
https://tellfix.app/integrations/linear.
Setting up the Linear app on your own deployment: below, and the env table in
[`self-hosting.md`](self-hosting.md).

## How it works

- **Connecting.** A Team admin presses Connect Linear in a project's settings
  (Settings → Destinations). Tellfix sends them to Linear's consent screen with
  OAuth 2.0 as an **app actor** (`actor=app`), so issues are created by the
  Tellfix app rather than by the person who connected it. Scopes: `read`,
  `issues:create`, and `comments:create` (connections created before comment
  sync need to reconnect to grant `comments:create`: Add workspace, then
  authorize the same workspace). Until then a public reply shows as failed to
  sync, with a Retry, and reports go on being filed. The connection is one
  Linear workspace (organization id) per Tellfix Team; a Team can connect
  several.
- **Tokens.** Linear's access tokens last 24 hours and come with a refresh
  token that is replaced on every use. Both are sealed together with
  `INTEGRATIONS_ENCRYPTION_KEY`, refreshed five minutes before they expire,
  and saved only over the pair they replaced (`replaceCredentials`), so two
  refreshes at once can't leave a used-up token behind. A refresh Linear
  refuses marks the connection as needing reconnecting.
- **The destination.** Per project: a team, optionally a project, and for bugs
  and feature requests separately, labels and the state a new issue starts in
  (Linear's default otherwise: Triage if the team uses it, else Backlog). Each
  id is checked against Linear when it is saved. A saved label later deleted
  in Linear shows as "(removed in Linear)" in the picker, and the issues it
  makes fail with Linear's message until it is unticked.
- **The issue.** Title and Markdown description come from `renderTicket()` in
  `@tellfix/integrations`, the same body a GitHub issue gets. The delivery
  keeps the issue's id (it survives a rename or a move to another team) and
  its URL.
- **Failures.** Every delivery is recorded on the report: sent with a link, or
  failed with Linear's message and a retry in the inbox, like every other
  destination.

## Two-way status

Only a move between to-do and done syncs, as with GitHub (`linear-sync.ts`):

| In Linear | In Tellfix |
|---|---|
| A `completed` state | Resolved |
| A `canceled` state (Canceled, Duplicate) | Closed, won't fix |
| Any other state, from one of those | Open |

| In Tellfix | In Linear |
|---|---|
| Resolved | The team's first `completed` state |
| Closed | The team's first `canceled` state |
| Reopened | The team's first `unstarted` state (else `backlog`, else `triage`) |

Linear → Tellfix arrives on `POST /webhooks/linear`: the app's webhook, which
Linear signs with `Linear-Signature` (hex HMAC-SHA256 of the raw body) and a
`webhookTimestamp` that must be within a minute. Only `Issue` updates whose
`updatedFrom` has a `stateId` are acted on, and the issue is read back from
Linear rather than trusted from the event. `OAuthApp` `revoked` removes the
workspace's connections and their destinations. A destination can turn sync
off (`syncStatus: false`; "Complete and reopen issues on both sides" in the
dashboard).

## Creating the Linear app

1. In Linear, **Settings → API → OAuth applications → New**. Callback URL:
   `<PUBLIC_API_URL>/api/integrations/linear/callback`. Turn on **Public** to
   let workspaces other than yours connect.
2. Turn on **Webhooks** for the app: URL `<PUBLIC_API_URL>/webhooks/linear`,
   with the **Issues** and **Comments** data-change events. Linear creates that
   webhook in each workspace that authorizes the app, and sends the `OAuthApp`
   revoked event to it. Without the **Comments** event, inbound comment sync
   from Linear does nothing.
3. Set `LINEAR_CLIENT_ID`, `LINEAR_CLIENT_SECRET`, `LINEAR_WEBHOOK_SECRET`
   (the webhook's signing secret) and `INTEGRATIONS_ENCRYPTION_KEY` on the
   backend, and deploy. Without the client id and secret, or the key, the
   Linear card says it isn't set up and its routes answer 503. Without the
   webhook secret, every webhook is refused: issues are still filed, and
   Tellfix → Linear status still syncs, but changes made in Linear stay there.

`LINEAR_API_URL` points the backend at another Linear API (default
`https://api.linear.app`). Development uses it for the local fake:
`pnpm -F @tellfix/backend fake:linear`, then
`LINEAR_API_URL=http://localhost:8792`, `LINEAR_CLIENT_ID=fake-client-id`,
`LINEAR_CLIENT_SECRET=fake-client-secret` and
`LINEAR_WEBHOOK_SECRET=fake-webhook-secret`. Its consent screen is at the same
address; `/issues` lists what was filed and moves an issue (set
`FAKE_LINEAR_WEBHOOK_URL` to your backend's `/webhooks/linear` for the move to
reach it), and has a Revoke button.

## Not built yet

- Personal API keys: connecting is OAuth only.
- Uploading the screenshot through Linear's file API: the description links
  to it, as the GitHub issue does, and Linear copies the image into its own
  storage when it saves the issue.
- Priority, assignee, cycle or estimate on new issues, and syncing comment edits
  or deletions (two-way comment sync is opt-in per destination and syncs new
  comments only).
- Pickers list the first 250 labels and 100 projects and states of a team.
