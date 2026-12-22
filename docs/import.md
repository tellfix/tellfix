# Switch from BugHerd or Marker.io

You can bring the reports you already have in BugHerd, Marker.io or another
tool into a Tellfix project, so your backlog moves with you. Each report
comes across with its text, status, priority, page, reporter and date, plus
links to its screenshot and files. Columns that Tellfix has no field for are
kept with the report as extra details, not dropped.

There are four ways to import:

- **The dashboard** includes an interactive CSV import wizard under **Project
  Settings → Tools** (and on the empty-project onboarding screen). Drop a CSV
  export from BugHerd, Marker.io, or another tool, review or override column
  mappings, preview valid rows and row-level errors, and import in batches of
  100 right in the browser.
- **The CLI** reads a CSV export from BugHerd or Marker.io, or a JSON file in
  the format below: `tellfix issue import <file>`.
- **An AI app connected to Tellfix** (MCP) uses its `import_issues` tool. It
  can map any export you give it, including ones the CLI doesn't read.
- **The API**: `POST /api/projects/<id>/issues/import`, described below.

Importing is idempotent. Each report is identified by the tool it came from
and its id in that tool, and one that is already in the project is skipped.
You can run the same import again, or import a newer export over an older
one, and only the reports that are new get added.

Imported reports **are not sent** to the project's trackers (GitHub, Azure
DevOps, Slack, webhooks). Without that, importing a backlog of 500 would file
500 tickets. To send them anyway, enable **Send imported reports to connected
destinations** in the dashboard preview step, pass `--deliver` to the CLI, or
pass `"deliver": true` to the API.

Importing needs an admin or owner role in the project's team.

## 1. Export from your current tool

**BugHerd:** open the project, then export its tasks as CSV. Include every
column you want to keep. Archived tasks are only in the export if you
include them.

**Marker.io:** open the project's issues list and export it as CSV, with
every column you want to keep.

Both tools let you choose columns and have renamed some over time. The CLI
matches columns by name, ignoring case, spaces and punctuation, and knows
several names for each field (see the table below). If a column isn't
recognized, it is kept as an extra detail.

## In the dashboard

Team admins can import a CSV export directly in the browser without installing
the CLI:

1. Open **Project Settings → Tools** (or click **Import from CSV** on the
   empty-project onboarding screen).
2. Drop a `.csv` file or choose one from disk. BugHerd and Marker.io exports are
   detected automatically; for any other tool, enter a short lowercase source
   name (such as `jira`).
3. Review the automatic column matches and adjust any column via dropdown. Map
   an ID column plus a title or description column. Unmapped columns stay
   attached as extra report details unless you choose **Skip column**.
4. Review the dry-run preview (valid row counts by kind and status, sample rows,
   and any row-level problems by 1-based spreadsheet row number), then run the
   import. Reports are sent in sequential batches of up to 100 items, and if a
   network error interrupts a run, **Retry remaining** resumes without
   duplicating already imported rows.

## 2. Check the import with a dry run

```sh
npm install -g @tellfix/cli   # or: curl -fsSL https://tellfix.app/install.sh | sh
tellfix issue import bugherd-tasks.csv --dry-run
```

A dry run reads the file and shows what it would import: how many reports,
of which kinds and statuses, the first few rows, which columns are kept as
extra details, and which rows can't be imported and why. It doesn't log in
or send anything. Add `--json` to see each report exactly as it would be
sent.

The CLI tells a BugHerd export from a Marker.io one by its columns. If it
can't, say which with `--from bugherd` or `--from markerio`.

## 3. Import

```sh
tellfix login
tellfix issue import bugherd-tasks.csv --project "Acme Web"
```

```text
Imported 212, skipped 0 already there, 1 failed.
Not imported:
  row 48: no title or description
```

The CLI sends reports in batches of 100. If it stops part way, for example
because the network drops, run the same command again. Whatever was already
imported is skipped. The command exits with code 1 when any report wasn't
imported, and lists each one by its row number in the spreadsheet (the
header is row 1).

Imported reports appear in the dashboard with the rest. The report's detail
page shows **Imported from BugHerd · 101** (the source tool and the report's
id there) under Environment. Links to the original report, its screenshot
and its attachments are listed with the reporter's details.

## How columns are read

| Tellfix field | Column names it reads (any case, spaces and punctuation ignored) |
|---|---|
| Original id (required) | BugHerd: `Local Task ID`, `Task ID`, `ID`. Marker.io: `Issue ID`, `ID`, `Key` |
| Title | `Title`, `Summary`, `Subject`, `Name` |
| Text | `Description`, `Text`, `Body`, `Details`, `Comment`, `Feedback` |
| Kind | `Type`, `Issue type`, `Kind`, `Category` |
| Status | `Status`, `State`, `Column`, `Stage` |
| Priority | `Priority`, `Severity`, `Importance` |
| Page | `Page URL`, `URL`, `Website URL`, `Site URL`, `Page` |
| Reporter | `Reporter name`, `Requester`, `Reporter`, `Reported by`, `Created by`, `Author` |
| Reporter email | `Reporter email`, `Requester email`, `Email`, `Author email` |
| Reported at | `Created at`, `Created`, `Date created`, `Reported at`, `Date` |
| Screenshot | `Screenshot`, `Screenshot URL`, `Image` |
| Attachments | `Attachments`, `Attachment`, `Files` (every link in the cell) |
| Link to the original | BugHerd: `BugHerd URL`, `Task URL`, `Admin URL`. Marker.io: `Issue URL`, `Marker URL` |
| Browser | `Browser`, `User agent`, plus `OS` or `Operating system` |

A report needs an id and a title, a text, or both. When it has both, the
report's text is the title, a blank line, and the text.

**Statuses** are matched by word. A finished task in the old tool (`done`,
`closed`, `fixed`, `resolved`, `archived`) becomes **resolved**. In Tellfix,
**closed** means "won't be acted on", so only words that say that
(`won't fix`, `duplicate`, `can't reproduce`, `spam`) become closed, with
that reason. `backlog` and `feedback` become **new**, `to do` and `open`
become **open**, and `doing`, `in progress` and `in review` become
**in progress**. A status that isn't recognized leaves the report **new**
and keeps the original as a detail named "Status in bugherd".

**Priorities and severities:** `critical`, `blocker` and `highest` become
urgent; `high` and `major` become high; `normal` and `medium` become medium;
`low`, `minor` and `trivial` become low. Anything else is kept as a detail.

**Kind:** a type of `feature`, `feature request`, `suggestion`,
`improvement`, `idea` or `enhancement` makes a feature request. Anything
else, or no type column (BugHerd has none), makes a bug report.

**Dates** are read in ISO form (`2025-03-04`, `2025-03-04 05:06:07 UTC`,
`2025-03-04T05:06:07+01:00`). A date without a time zone is read as UTC. A
date like `04/03/2025` could mean either April or March, so it is kept as a
detail named "Reported" and the report is dated when it was imported.

**Links** must be `http` or `https`. A page column that holds a path rather
than a link, such as `/about`, is kept as a detail.

**Files** aren't copied: the screenshot and attachments stay where your old
tool stores them, and the report links to them. Some tools' links stop
working once your account there closes. Download anything you need to keep
before you cancel.

**BugHerd's `Site`** is a project name, not a page, so it is kept as a
detail.

## Other tools

For a CSV from another tool, name the tool with `--source`:

```sh
tellfix issue import jira-export.csv --from csv --source jira
```

Columns are read with the same names as above. The file needs an id column
and a title or description column.

You can also write a JSON file in Tellfix's format and import that.

## The JSON format

```json
{
  "source": "jira",
  "items": [
    {
      "originalId": "WEB-101",
      "title": "Checkout total is wrong",
      "text": "After a coupon the total shows 0.",
      "kind": "bug",
      "status": "open",
      "priority": "high",
      "pageUrl": "https://shop.example.com/checkout",
      "reporterName": "Ada",
      "reporterEmail": "ada@example.com",
      "createdAt": "2025-03-04T05:06:07Z",
      "screenshotUrl": "https://files.example.com/101.png",
      "attachmentUrls": ["https://files.example.com/101.log"],
      "sourceUrl": "https://example.atlassian.net/browse/WEB-101",
      "userAgent": "Chrome 120 on macOS",
      "fields": [{ "label": "Epic", "value": "Payments" }]
    }
  ]
}
```

Each item needs `originalId` (or `id`) and a `title`, a `text` or both.
Every other field is optional:

| Field | Values | Default |
|---|---|---|
| `source` | The tool, one lower-case word: `bugherd`, `markerio`, `jira`. On the file or on each item | `--source` |
| `kind` | `bug`, `feature` | `bug` |
| `status` | `new`, `open`, `in_progress`, `resolved`, `closed` | `new` |
| `closeReason` | `wont_fix`, `duplicate`, `not_reproducible`, `spam` (required with `closed`, and implies it) | none |
| `priority` | `none`, `low`, `medium`, `high`, `urgent` | `none` |
| `createdAt` | ISO 8601 | when it is imported |
| `pageUrl`, `screenshotUrl`, `attachmentUrls`, `sourceUrl` | `http(s)` links | none |
| `fields` | Extra details, as `{ "label", "value" }` | none |

A bare array of items also works, if each item has its own `source` or you
pass `--source`.

## The API

```sh
curl -X POST "https://app.tellfix.app/api/projects/$PROJECT_ID/issues/import" \
  -H "Authorization: Bearer $TELLFIX_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{ "items": [ { "source": "jira", "originalId": "WEB-101", "title": "Checkout total is wrong" } ] }'
```

The body is `{ "items": [...], "deliver": false }`, with 1 to 100 items, each
item as in the JSON format above with its `source`. Make a token in the
dashboard under API tokens. The answer says what happened to each item, in
the order you sent them:

```json
{
  "created": 1,
  "skipped": 0,
  "failed": 0,
  "results": [
    { "index": 0, "source": "jira", "originalId": "WEB-101", "status": "created", "id": "0b9f3c1e-…" }
  ]
}
```

`skipped` means a report with that source and id is already in the project,
and `id` is that report's id. A `failed` item has an `error` saying why, and
the other items are still imported. A body that isn't a list of 1 to 100
items gets a `400`. A caller who isn't an admin of the project's team gets a
`403`.

## Through an AI app

With Tellfix connected to Claude, ChatGPT, Cursor or another MCP client (see
[mcp.md](mcp.md)), attach your export and ask:

> Import this Marker.io export into the Acme Web project in Tellfix.

The app maps the columns, sends the reports in batches of 100 with the
`import_issues` tool, and reports what was created, skipped and failed. The
same rules apply: each report is imported once, and nothing is sent to your
trackers unless you ask for that.
