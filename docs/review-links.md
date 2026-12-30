# Review links

A review link lets someone outside your team, such as an agency's client or
an outside tester, send reports as themselves without a Tellfix account. You
make one link per person in the dashboard. When they open your site through
it, every report they send names them and says which link it came through.
Revoke the link and it stops working on their next page load or report.

A project can also show its widget **only** to visitors who came through a
working link, so a client's staging site doesn't show it to everyone else.

## Making a link

1. Open the project's **Settings** and find **Review links**. Team admins make
   and revoke links; members can see them.
2. Enter who the link is for (the name reports will show), an email if you
   want one on their reports, and how long it lasts: 7, 30 (the default) or
   90 days, or no expiry.
3. Click **Create link**. The link is shown **once**: copy it now. Change the
   page it opens on if you want them to start somewhere other than your
   project's first allowed domain.

The link is your page with `?tellfix_review=<token>` added, for example:

```text
https://staging.client.com/?tellfix_review=tfr_3q7...
```

Any page of the site with the widget works. Send each person their own link:
anyone who opens a link reports as the person it was made for.

## What the reviewer sees

Nothing changes for them except that the widget knows who they are. When
the page loads, the widget:

- takes the token off the address, so it doesn't stay in the address bar,
  in the browser history, or in the page URL that reports carry;
- keeps it in the tab's session storage, so it lasts for every page of your
  site that tab goes on to, reloads included, until the tab is closed. It is
  not a cookie, so none of it reaches your own server. A tab the reviewer
  opens by hand starts without it: they open the link again there;
- sends it with every report.

If your app already calls `Tellfix.identify()` (or passes `identity`), that
person stays the reporter, and the report also shows the review link. If it
doesn't, the report is filed under the link's name and email.

## What your team sees

- The report's **Reported by** card has a **Review link** line with the
  link's name.
- Tickets sent to GitHub, Azure DevOps, Slack or a webhook have a
  **Review link** row, and the MCP server's `get_issue` a `Review link:`
  line.
- **Settings → Review links** lists every link with its status (Active,
  Expired, Revoked), when it was made, when it was last opened (to within a
  few minutes) and when it ends.

## Revoking

Click **Revoke** next to the link. It stops working at once:

- the next page load through it no longer names the reviewer, and the widget
  forgets the token (a single-page app asks again on a full page load, not on
  each route change);
- the next report sent with it arrives without the reviewer (or, on a
  link-only project, is refused).

A revoked link stays in the list, so older reports still say whose they
were. Expired links behave the same as revoked ones.

## Showing the widget only to review-link visitors

Tick **Show the widget only to visitors with a review link**. Then:

- a visitor without a working link sees no widget at all: not the launcher,
  and not when your own button calls `Tellfix.open()`;
- reports without a working link are refused (`403`, code
  `review_link_required`), even from someone who calls the API directly.

Untick it to show the widget to everyone again. Either way it takes effect on
each visitor's next page load; a report is checked the moment it is sent.

## How it works

- **Tokens** are `tfr_` plus 256 random bits. The backend keeps only their
  SHA-256, the same way it keeps API tokens, so a copy of the database opens
  nothing. A token is shown once, when the link is made.
- **No caching.** As the widget loads it asks `POST /ingest/access` whether to
  show and whether the link still works. The answer is never cached (`Cache-
  Control: no-store`), and every report is checked against the link again at
  `/ingest`.
- **One small request per page load.** The access check runs on every page
  load of every project, so a project can turn on link-only at any time. Its
  body is JSON sent as `text/plain`, which browsers send cross-origin without
  a preflight. The launcher shows at once, as it did before review links,
  and goes if the answer says to hide it. A browser that was told to hide a
  project's widget remembers that (a `tellfix:link-only:<projectKey>` flag in
  local storage, nothing about the visitor), so on its later page loads the
  launcher waits for the answer (up to 4 seconds) instead of appearing and
  then disappearing. A project with widget targeting rules sets the same
  flag, since they may hide the launcher on the page. A yes without rules
  clears it.
- **Fails open.** If the check can't be made (network error, an older
  self-hosted backend without review links), the widget shows. A link-only
  project still refuses reports without a working link, because `/ingest`
  checks every report itself.
- **Tokens stay out of reports.** If a token is still in the page address
  when a report is sent (an older widget, `reviewLinks: false`, or a token
  after `#` under hash routing), the widget replaces its value with
  `redacted`, as it does other secret-looking parameters, and the backend
  takes the `tellfix_review` parameter out of the report's page address
  before storing it.
- **The server decides.** A report says which link it came through only when
  the backend found a working link for the token: a `reviewLink` a widget
  sends in the report's metadata is dropped.

## For developers

### Turning it off in the SDK

`tellfixTransport({ ..., reviewLinks: false })` (from `@tellfix/web/core`)
skips all of it: the token is left in the address, nothing is sent, and no
access check is made, so the widget always shows. A link-only project then
refuses this widget's reports.

A custom `Transport` has no `access()` and the widget always shows with it.
Implement `access()` to decide yourself.

### API

All under the dashboard API, for the project's Team:

| Method and path | Who | What |
|---|---|---|
| `GET /api/projects/:id/review-links` | Members | `{ required, links }`, newest first, revoked ones included |
| `POST /api/projects/:id/review-links` | Admins | Body `{ name, email?, expiresInDays? }` (`expiresInDays`: 1 to 366, or `null` for never; default 30). Answers `201` with the link and its `token`, once |
| `DELETE /api/projects/:id/review-links/:linkId` | Admins | Revokes the link; revoking again keeps the first time |
| `PUT /api/projects/:id/review-links/required` | Admins | Body `{ required: boolean }` |

And on the public ingest endpoint:

| Method and path | What |
|---|---|
| `POST /ingest/access` | Body `{ projectKey, reviewToken? }`. Answers `{ show, review: "valid" \| "invalid" \| "none", reviewer? }` |
| `POST /ingest` | The report's `json` part takes an optional `reviewToken` |

### Plans

Review links come with every project; there is no separate plan for them.

### Self-hosting

Review links are an optional store module, `reviewLinks`
(`backend/src/store/types.ts`). The Postgres and Convex stores have it;
migration `0020_review_links` adds the `review_links` table and the
`projects.review_links_only` column. A store without the module serves no
review-link routes, the dashboard hides the section, and every widget shows.
