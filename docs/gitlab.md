# GitLab

Tellfix files every new report as a GitLab issue, in the project a Tellfix
project picks, on gitlab.com or on a GitLab server of your own. Closing the
issue in GitLab resolves the report, and resolving, closing or reopening the
report in Tellfix closes or reopens the issue.

Setting up GitLab on your own deployment: below, and the env table in
[`self-hosting.md`](self-hosting.md).

## How it works

- **Connecting gitlab.com.** A Team admin presses Connect gitlab.com in a
  project's settings (Settings → Destinations). Tellfix sends them to GitLab's
  sign-in with our OAuth application, the `api` scope and PKCE (S256). The
  connection is one GitLab user on gitlab.com; its label is `@username on
  gitlab.com`.
- **Connecting your own GitLab server.** Our OAuth application only exists on
  gitlab.com, so a server of your own connects with an access token instead:
  a personal, project or group access token with the `api` scope (`read_api`
  can't create issues or webhooks). Use your own GitLab server → paste the
  server's address and the token. Tellfix tries it (`GET /api/v4/user`, and
  the token's scopes where GitLab 15.5 and later say them) before keeping it.
  GitLab 15.0 or later. Only the address's origin is used: a server under a
  path of a host (`https://example.com/gitlab`) isn't supported.
- **Which servers Tellfix will call.** The address is held to the same rules
  as a webhook's URL: https, and a public address. A local or private address
  (`localhost`, `10.x`, `192.168.x`, a link-local cloud metadata address, or a
  name that resolves to one) is refused, and checked again on every
  connection made to the server. A server only reachable inside a private
  network can't be reached from Tellfix. `WEBHOOKS_ALLOW_PRIVATE_URLS=true`
  lifts this on a deployment of your own, inside your network.
- **Whose name is on the issues.** GitLab has no app identity: issues are
  filed, closed and reopened as the user the connection belongs to. A project
  or group access token makes that the token's bot user, which keeps working
  when people leave.
- **Tokens.** Stored sealed with `INTEGRATIONS_ENCRYPTION_KEY`, with the
  server's address. A gitlab.com access token lasts two hours: it is
  refreshed five minutes before it expires, and the new pair is saved only
  over the pair it replaced, since GitLab ends the old pair as it hands out a
  new one (of two refreshes at once, the second takes the first's). A refresh
  GitLab refuses, or a pasted token it rejects, marks the connection as
  needing a new sign-in or token, and reports stop until someone gives one.
- **Filing.** The title and Markdown body are the ones GitHub gets. The
  screenshot (and the highlighted crop) are uploaded to the project
  (`POST /projects/:id/uploads`) and shown from there, so on a private project
  only those who can see the project see them; a file that won't upload falls
  back to its Tellfix link. Bugs and feature requests each get their own
  labels, which GitLab makes when the project doesn't have them. Issues can be
  filed as confidential. A refused issue is recorded with GitLab's message,
  with a retry in the inbox, and `tellfix issue send <id> --to gitlab` sends
  it again.

## Two-way status

GitLab issues are only open or closed, so only a change across the line
between to do and done syncs:

| In GitLab | In Tellfix |
| --- | --- |
| Closed | A report not yet done is resolved |
| Reopened | A resolved or closed report is reopened |

| In Tellfix | In GitLab |
| --- | --- |
| Resolved or closed | The issue is closed |
| Reopened | The issue is reopened |

GitLab has no app-wide webhook, so each destination adds a project webhook
when it is saved with sync on: `POST /projects/:id/hooks` to
`<PUBLIC_API_URL>/webhooks/gitlab/<connection id>`, issue and
confidential issue events only (an issue can be made confidential after it is
filed), with SSL
verification, and a secret token worked out for that connection and project
from `INTEGRATIONS_ENCRYPTION_KEY`. Every event's `X-Gitlab-Token` is checked
against it (in constant time), so a hook can only speak for its own project.
The report is found by the server, the project's id and the issue's number,
which a renamed or moved project keeps, and the issue is then read from
GitLab rather than trusted from the event. A
change Tellfix made comes back as an event too, and changes nothing, since
the report is already on that side. Events that change nothing are answered
200, so GitLab doesn't turn the hook off.

Adding a hook takes the **Maintainer** role. A destination saved by someone
who is only a Developer on the project is saved with sync off, and the
dashboard says why; the project picker marks those projects. Saving again on
the same project keeps the hook; moving to another project, turning sync off,
or stopping removes it, and so does disconnecting the account. A hook Tellfix
couldn't remove (its token was already rejected) is answered 404 once its
connection is gone, which GitLab treats as a failure and, after a few, turns
the hook off; remove it in the project's Settings → Webhooks.

## The gitlab.com OAuth application

1. On gitlab.com, under an account or group of yours: **User settings (or the
   group's Settings) → Applications → Add new application**.
   - Name: Tellfix
   - Redirect URI: `<PUBLIC_API_URL>/api/integrations/gitlab/callback`
     (`https://app.tellfix.app/api/integrations/gitlab/callback` for
     tellfix.app)
   - Confidential: yes
   - Scopes: `api`
2. Set its **Application ID** as `GITLAB_CLIENT_ID` and its **Secret** as
   `GITLAB_CLIENT_SECRET`, with `INTEGRATIONS_ENCRYPTION_KEY`.

Without the application, Teams can still connect a GitLab server of their
own (or gitlab.com itself) with an access token; the Connect gitlab.com
button is hidden. Without `INTEGRATIONS_ENCRYPTION_KEY` the GitLab card says
it isn't set up and its routes answer 503.

`GITLAB_URL` points the OAuth sign-in at another GitLab (default
`https://gitlab.com`). Development uses it for the local fake:
`pnpm -F @tellfix/backend fake:gitlab` (http://localhost:8793) with
`GITLAB_CLIENT_ID=fake-client-id` and `GITLAB_CLIENT_SECRET=fake-client-secret`;
`/issues` there lists what was filed, with Close and Reopen buttons that send
the hook events, and the token `fake-glpat` connects it as a server of your
own (with `WEBHOOKS_ALLOW_PRIVATE_URLS=true`, since it is on localhost).

## Not built yet

- An OAuth application a Team registers on its own server (client id and
  secret stored on the connection), for servers where a pasted token won't do.
- GitLab's signing tokens on webhooks (`webhook-signature`) in place of the
  secret token.
- Group webhooks, comments, assignees, milestones and merge requests.
