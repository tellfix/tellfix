# @tellfix/server

The receiving end of a Tellfix report. `parseIngest()` reads the widget's
upload from a web-standard `Request` and hands back typed data or a ready
error, so any server that has `Request` (Node 18+, Bun, Deno, Workers) can
accept reports without the Tellfix database. The Tellfix backend uses it.

## Use

```ts
import { parseIngest, DEFAULT_INGEST_LIMITS } from "@tellfix/server";

async function handle(request: Request): Promise<Response> {
  const parsed = await parseIngest(request, DEFAULT_INGEST_LIMITS);
  if (!parsed.ok) return Response.json(parsed.body, { status: parsed.status });

  const { payload, files } = parsed;
  // payload.projectKey, payload.text, payload.region, payload.metadata
  // files.screenshot, files.session, files.audio, files.video, files.events,
  // files.crash (each a File or undefined); parsed.events and parsed.crash
  // are those two parts read and checked
  const id = await store(payload, files);
  return Response.json({ id }, { status: 201 });
}
```

`parseIngest` checks the shape of the upload and the size of each file.
Everything else is yours: whether the project key exists, whether the
request's `Origin` is allowed, where the files go.

## Install

Inside this monorepo the package is consumed from source:

```json
{ "dependencies": { "@tellfix/server": "workspace:*" } }
```

It is not on npm: the one Tellfix package for npm is the browser SDK,
[`@tellfix/web`](../web/README.md). Use this one from the repository.

## On its own

No Tellfix backend, no database: a whole receiver in one file. It runs as is
on Bun (`bun server.ts`), Deno (`deno serve server.ts`) and Cloudflare Workers.
Point the widget's `data-endpoint` (or `tellfixTransport()` in
`@tellfix/core`) at it, and answer the preflight (see [CORS](#cors)).

```ts
import { parseIngest, DEFAULT_INGEST_LIMITS } from "@tellfix/server";

export default {
  async fetch(request: Request): Promise<Response> {
    const parsed = await parseIngest(request, DEFAULT_INGEST_LIMITS);
    if (!parsed.ok) return Response.json(parsed.body, { status: parsed.status });
    console.log(parsed.payload.metadata.url, parsed.payload.text, parsed.files.screenshot?.size);
    return Response.json({ id: crypto.randomUUID() }, { status: 201 });
  },
};
```

To send what arrives on to GitHub or Azure DevOps, add
`@tellfix/integrations`; its README has the two together.

## The wire format

This is what `tellfixTransport()` in `@tellfix/core` sends and what
`parseIngest()` reads. A backend in any language can implement it.

`POST <endpoint>` with a `multipart/form-data` body.

| Part | Type | Required | Notes |
|---|---|---|---|
| `json` | text | yes | A JSON string, shape below |
| `screenshot` | file, `image/*` | optional; a bug needs a capture, `text`, or `audio` | PNG, the viewport with the user's marks baked in. The bytes must be PNG, JPEG or WebP (anything else, SVG included, is a 400) |
| `session` | file, `application/gzip` or `application/json` | | rrweb event log `{ v: 1, events, audioOffsetMs? }`, gzipped when the browser can |
| `video` | file, `video/*` | | a screen recording (older clients) |
| `audio` | file, `audio/*` | optional; satisfies a bug or feature request without `text` | voice note, or the mic track of a recording |
| `attachments` | file, repeated | no | supporting files the user picked, up to 5: PNG, JPEG, WebP, GIF, PDF, TXT, LOG, CSV, JSON, HAR, ZIP, DOC, DOCX or MP4, by file extension. `parsed.attachments` has each with a cleaned filename and a safe type; serve anything but an image as a download |
| `events` | file, `application/json` | no | from a native app: the steps the user took, below |
| `crash` | file, `application/json` | optional; a bug's capture on its own | from a native app: its last crash, ANR or hang, below |

A report is a bug unless the `json` part says `"kind": "feature"`. A bug
accepts a capture (a screenshot, a session, a video, or from an app that
crashed, whose screen is gone, a crash), non-blank `text`, or `audio`, so a
note or voice memo still sends if screenshot capture fails. A feature
request is told, so it needs words: non-blank `text`, or `audio`. Its
screenshot is optional.

The `json` part:

```jsonc
{
  "projectKey": "pk_...",            // required, must start with "pk_"
  "kind": "feature",                 // optional, "bug" or "feature"; absent means "bug"
  "importance": "important",         // optional, "nice", "important" or "critical";
                                     // only kept on a feature request
  "text": "the button does nothing", // optional, up to 10000 chars
  "region": {                        // optional, only when marks were drawn: on the
                                     // screenshot, or in view when a recording stopped
    "x": 100, "y": 150, "width": 200, "height": 100,
    "selector": "main > form > button",  // optional, CSS path under the marks
    "component": {                       // optional, React pages only
      "stack": ["SettingsPage", "BillingCard", "SaveButton"], // outermost first, ≤ 20
      "source": { "file": "src/billing/Card.tsx", "line": 42, "column": 7 } // dev builds
    }
  },
  "metadata": {                      // required
    "url": "https://app.example/orders",
    "title": "Orders",
    "viewport": { "width": 1280, "height": 800 },
    "devicePixelRatio": 2,
    "userAgent": "...",
    "language": "en-US",
    "timezone": "Asia/Kolkata",
    "selector": "main > form > button",  // optional, mirrors region.selector
    "component": { "stack": ["..."] },   // optional, mirrors region.component
    "consoleErrors": ["TypeError: ..."], // last 20, oldest first
    "console": [                        // optional, timed console messages
      { "at": 1765600000000, "level": "warn", "text": "...", "repeats": 3 }
    ],
    "requests": [                       // optional, requests the page made
      { "at": 1765600001000, "method": "POST", "url": "https://app.example/api/pay",
        "status": 500, "ms": 120 }
    ],
    "actions": [                        // optional, what the user did on the page
      { "at": 1765600000500, "type": "click", "target": "button#pay", "label": "Pay" }
    ],
    "identity": {                       // optional, every field optional
      "id": "u_1", "email": "a@b.c",
      "name": "Ana Lima",               // up to 200 chars
      "phone": "+1 555 0100"            // up to 50 chars
    },
    "fields": [                         // optional, the host app's own details
      { "label": "Plan", "value": "Pro", "highlight": true },
      { "label": "Account ID", "value": "acc_9", "type": "id" }
    ],
    "platform": "ios",                  // optional, "web", "ios" or "android"; absent means "web"
    "app": {                            // optional, from a native app
      "id": "com.acme.app", "name": "Acme", "version": "2.3.0", "build": "45"
    },
    "device": {                         // optional, from a native app
      "model": "iPhone16,2", "manufacturer": "Apple", "osName": "iOS", "osVersion": "18.1",
      "orientation": "portrait",        // optional, "portrait" or "landscape"
      "network": "wifi"                 // optional, "wifi", "cellular", "ethernet", "offline" or "unknown"
    },
    "sdk": { "name": "tellfix-ios", "version": "0.1.0" }  // optional
  }
}
```

`console` and `requests` are the page's recent past, oldest first, for a bug
report: up to 100 of each. `at` is epoch milliseconds, the clock a session
replay's events use. A console entry's `level` is `error`, `warn`, `info`,
`log` or `debug`, its `text` up to 4,000 chars, and `repeats` counts the same
line logged again in a row within a second; later, it is an entry of its own. A request has its `method` (up to 20 chars) and `url`
(up to 2,000), then `status` and `ms` once it ended, or `failed` (`network`,
`aborted` or `timeout`) when no response came; with neither, it was still
running. There are never headers or bodies.

`actions` is what the user did, oldest first; the last 100 are kept. `type` is
`click`, `input` or `navigate`. A click and an input have the element's CSS
path in `target` (up to 1,000 chars), a click also what the control says in
`label` (up to 200) and in `repeats` how many times it was clicked in a row.
A `navigate` has the address in `url` (up to 2,000). What was typed is never
sent. Longer values are cut.

`fields` is whatever the host app wants on every report, in its own words:
up to 30 entries, `label` 1-60 chars, `value` up to 500. `type` is optional,
one of `text`, `email`, `phone`, `url` or `id`, and only changes how the
dashboard shows the value. `highlight: true` also shows the value under the
reporter's name. Tellfix stores them as sent.

### Reports from native apps

A mobile SDK sends the same parts and the same `json` part, with `platform`
set to `ios` or `android` and the `app`, `device` and `sdk` objects. Inside
them `name`, `manufacturer`, `orientation` and `network` are optional; the
rest is required and not blank. Caps: `app.id` 255 chars, `name` and
`model` 100, versions and builds 50, `osName` 30, `sdk.name` 50. The SDK
fills the web fields so that everything reading them keeps working:

| Field | From an app |
|---|---|
| `url` | a deep link to the screen when the app has one, otherwise `""` |
| `title` | the screen's name (view controller, route or destination) |
| `viewport` | the window in points (iOS) or dp (Android); `region` uses the same unit |
| `devicePixelRatio` | the screenshot's width over `viewport.width`, so the crop lines up |
| `userAgent` | one readable line, e.g. `Tellfix-iOS/0.1.0 (iPhone16,2; iOS 18.1) com.acme.app/2.3.0 (45)` |
| `language`, `timezone` | the device's locale (BCP 47) and IANA time zone |
| `consoleErrors` | the app's recent error log lines, last 20, shown as "Recent logs" |
| `selector`, `region.selector` | optional, a view path or accessibility identifier |

The screenshot is a PNG, downscaled by the SDK to 2x so it stays under the
5 MB cap. A voice note is `audio/mp4` (AAC). The dashboard, tickets, the CLI
and the MCP server show a report from an app with Screen, App, Device and
Network rows in place of Page, Browser and Viewport.

[`fixtures/mobile-report.json`](fixtures/mobile-report.json) is a whole
`json` part from an app. `src/schema.test.ts` checks it parses with nothing
dropped; each SDK's own tests encode a report and compare it with this file,
so the SDKs and the schema can't drift apart.

### Steps and crashes from native apps

Two more parts a native SDK sends. Both are JSON, `application/json`, up to
1 MB each. Their types are `AppEventLog` and `CrashContext` in
`@tellfix/shared`.

Every time in them, `at`, is **milliseconds before the report was started**
(the shake, or the report button): 0 is that moment, and a bigger number is
further back. It never comes from the device's wall clock, so a clock set
wrong doesn't move it. A screen recording sent as `video` ends at that same
moment, which is how the dashboard marks taps on it.

**`events`**: the steps the user took, oldest first.

```jsonc
{
  "v": 1,                               // required, 1
  "events": [                           // required, up to 1,000, oldest first
    { "at": 94000, "type": "launch" },  // the app started
    { "at": 93500, "type": "screen", "name": "Home",          // the screen's name
      "class": "HomeViewController" },  // optional, the view controller or activity
    { "at": 88200, "type": "tap",
      "label": "Cart",                  // optional, the accessibility label
      "id": "tab.cart",                 // optional, the accessibility identifier or view ID
      "element": "tab",                 // optional, button, switch, cell, tab, link, ...
      "x": 236, "y": 812 },             // optional, points (iOS) or dp (Android), as `viewport`
    { "at": 60300, "type": "input", "field": "Card number" },   // typed in a field: never the text
    { "at": 80100, "type": "scroll", "target": "Cart items",    // optional, the scrolled view
      "direction": "down" },            // optional, up, down, left or right
    { "at": 41000, "type": "app", "state": "background" },      // or "foreground"
    { "at": 34800, "type": "network", "status": "cellular" },   // wifi, cellular, ethernet, offline, unknown
    { "at": 12100, "type": "log", "level": "error",             // optional, debug, info, warn, error
      "message": "PaymentService: card token request failed" }  // a Tellfix.log() line
  ]
}
```

Ingest checks the envelope and that each event has an `at` (0 or more) and a
`type` (1-30 chars). An `input` event keeps only its `field`: anything else
on it, such as what was typed, is dropped before it is stored (`parseIngest`
hands back the log that way as `events`; store that, not the raw part).
Everything else is stored as sent, and readers skip an
event of a type they don't know, so an SDK can send new types without its
reports being turned away. The SDK keeps the last 5 minutes or 200 events,
sends one `scroll` per gesture (readers merge a run of them), and leaves out
every tap and field on a masked view, label and all.

**`crash`**: what the system recorded about the app's last exit (Android's
`ApplicationExitInfo`, iOS's MetricKit), sent with the first report after it.

```jsonc
{
  "kind": "crash",                      // required, crash, anr or hang
  "at": 5400000,                        // required, ms before the report: when it crashed
  "reason": "REASON_CRASH",             // required, 1-1,000 chars, the system's reason
  "exception": "java.lang.IllegalStateException: Card token missing",  // optional, up to 1,000
  "signal": "SIGSEGV",                  // optional, up to 100
  "stack": "java.lang.IllegalStateException: ...\n\tat com.acme...",   // required, raw, may be ""
  "appVersion": "2.3.0",                // required, the version that crashed,
  "build": "45"                         // and its build: not always the one reporting
}
```

The stack is raw: unsymbolicated addresses on iOS, possibly obfuscated
frames on Android. Put the thread that crashed (an ANR's main thread) first:
tickets and the dashboard show the first lines. The Tellfix backend stores
the whole crash as `crash.json` and keeps its first 30 lines on the report.
A crash is a bug's capture by itself, so a report sent after one needs no
screenshot.

[`fixtures/mobile-events.json`](fixtures/mobile-events.json) and
[`fixtures/mobile-crash.json`](fixtures/mobile-crash.json) are whole parts.
`src/app-events.test.ts` checks they parse with nothing dropped; each SDK's
tests compare what it encodes with them.

Types live in `@tellfix/shared` (`FeedbackPayload`, `IssueKind`,
`Importance`, `CapturedMetadata`, `Region`, `AppInfo`, `DeviceInfo`, `SdkInfo`). The zod schemas in `schema.ts` validate against them and fail to
compile if the two drift.

### Responses

| Status | Body | When |
|---|---|---|
| `201` | `{ "id": "<issue id>" }` | stored |
| `400` | `{ "error": "Missing json part" }` | no `json` part |
| `400` | `{ "error": "Invalid json" }` | `json` is not JSON |
| `400` | `{ "error": "Invalid payload", "issues": [...] }` | `json` fails the schema; `issues` are zod issues |
| `400` | `{ "error": "<part> must be an image" }` etc. | wrong file type |
| `400` | `{ "error": "Missing screenshot, video, session, text or audio" }` | a bug with no capture, text or audio |
| `400` | `{ "error": "events must be application/json" }` etc. | `events` or `crash` sent as another type |
| `400` | `{ "error": "Invalid events json" }` etc. | `events` or `crash` is not JSON |
| `400` | `{ "error": "Invalid crash", "issues": [...] }` etc. | `events` or `crash` fails its format |
| `400` | `{ "error": "Missing text or audio" }` | a feature request with nothing said |
| `400` | `{ "error": "Attachment file type is not allowed" }` etc. | an attachment of another type, or whose bytes don't match its extension |
| `400` | `{ "error": "Too many attachments (maximum 5)" }` | more attachments than the limit |
| `413` | `{ "error": "<part> too large" }` | over the limit |

The Tellfix backend adds, after parsing:

| Status | Body | When |
|---|---|---|
| `200` | `{ "id": "<issue id>" }` | a retry: the project already has a report from an upload with this `Idempotency-Key`, sent in the last 24 hours (7 days for iOS and Android). Nothing more is stored |
| `400` | `{ "error": "Idempotency-Key must be ..." }` | the key is blank, over 255 characters, or not printable ASCII |
| `401` | `{ "error": "Unknown project key" }` | |
| `403` | `{ "error": "Origin not allowed" }` | the request's `Origin` is not one of the project's domains |
| `403` | `{ "error": "App not allowed" }` | `platform` is `ios` or `android`, the project lists apps, and `app.id` is not one of them |

`Idempotency-Key` is an optional request header, any string up to 255
printable ASCII characters (a UUID per report is the usual choice). A
mobile SDK sends one so that a retry after a lost connection doesn't make a
second report. The web widget sends none.

A project's apps are a filter against mistakes, such as a debug build or an
app the key was copied into. They are not authentication: an app's ID is a
string in the report, and anyone with the project key can send any value.
The same is true of a request with no `Origin` header, which the domain
check lets through.

### Limits

`DEFAULT_INGEST_LIMITS` is 5 MB screenshot, 50 MB video, 15 MB session,
10 MB audio, 1 MB events, 1 MB crash, 2 MB json, and 5 attachments of 10 MB
each, 25 MB together. Pass your own `IngestLimits` to change them.
The whole body may be their sum plus 64 KB (`maxIngestBodyBytes`; of video
and attachments, which no client sends together, only the larger counts), or
`totalBytes` when set: a declared `Content-Length` over it is a 413 before
anything is read. A part over its cap is a 413 naming the part.

Page and host metadata the widget sends as it finds it (the address, title,
selector, console errors, reporter identity) is cut to `METADATA_LIMITS`
and `TRAIL_LIMITS` rather than refused, so a long address never costs a
user their report.

## CORS

The widget posts cross-origin from the host page with no cookies. Answer the
preflight with `Access-Control-Allow-Origin` for the origins you serve.
