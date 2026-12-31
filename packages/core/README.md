# @tellfix/core

The Tellfix capture engine. Plain TypeScript, runs in the browser, no React
and no UI. It takes the screenshot, bakes the user's marks into it, records
the session, keeps the last console errors and slow interactions, and hands the finished report to
a `Transport`. Every Tellfix UI, including our own widget, is built on it.

Use it directly when you are building your own feedback UI. If you want
Tellfix's UI, see `@tellfix/widget`; if you are in React, `@tellfix/react`
holds an instance for you.

An app installs one package,
[`@tellfix/web`](../web/README.md), and gets this engine from its
`/core` entry. This README is the engine's reference.

## Install

Inside this monorepo the package is consumed from source:

```json
{ "dependencies": { "@tellfix/core": "workspace:*" } }
```

It is not published on its own: the one Tellfix package for npm is
[`@tellfix/web`](../web/README.md), which bundles it and exports it as
`@tellfix/web/core`.

## Use

```ts
import { createTellfix, tellfixTransport } from "@tellfix/core";

const tellfix = createTellfix({
  // Tellfix Cloud, or your own backend (see Transport below)
  transport: tellfixTransport({ endpoint: "https://app.tellfix.app/ingest", projectKey: "pk_..." }),
  identity: { id: user.id, email: user.email },
  onSubmitted: ({ id }) => console.log("filed", id),
});

// One report in progress. `exclude` is your own UI's root element, left out
// of the screenshot.
const draft = tellfix.draft({ exclude: panelEl });
draft.subscribe(() => render(draft.getState()));

draft.captureScreenshot();            // start rasterising the page now
draft.markUp(marks);                  // the marks' bounds become the region; baked in the background
await draft.submit({ text, audio });  // waits for the bake, then transport.send()
draft.cancel();                       // drop everything; the draft can be used again

tellfix.identify(null);              // sign-out: later reports carry no identity
tellfix.setSentry(Sentry);           // your Sentry namespace; see Sentry below
tellfix.destroy();                   // restores console.error, cancels live drafts
```

**Sentry.** A bug report carries the page's Sentry ids (`metadata.sentry`:
the last error event, the replay, the trace, and the organization and project
from the DSN), read when the page is captured. The `sentry` option, or
`setSentry()`, says where from: your Sentry namespace (`import * as Sentry
from "@sentry/browser"`), ids by hand (`{ eventId, replayId, traceId, dsn }`),
`true` for `window.Sentry` (the default) or `false` for none. Only the SDK's
public API is called (`lastEventId`, `getReplay`, `getTraceData`,
`getClient`), never `window.__SENTRY__`, and only ids are read. Sentry SDK
v7 has no `getReplay` or `getTraceData`, so with it only the event id and
the DSN's organization and project come through.
`sentryFeedback: true` also files each report with `Sentry.captureFeedback()`,
beside the error; it is off by default, as it sends the user's words to
Sentry.

A draft is one report, sent once: `submit()` rejects while a recording is
running or stopping, while an earlier `submit()` is still in flight, and after
one has succeeded, until `cancel()` starts the next report. Cancelling before
the upload starts sends nothing. During an upload, `tellfixTransport()` aborts
the request and stops retries. It can't undo a report the server already
received. A failed submit leaves the draft as it was, to try again. After
`destroy()`, `draft()` throws and the instance's other methods do nothing.

A recording instead of a screenshot:

```ts
const rec = draft.startRecording({ onAutoStop: () => void rec.stop() });
rec.ready.catch(showError);           // rejects at once if rrweb could not be loaded
rec.annotations.show(mark);           // drawn into the page, so it shows in the replay
rec.setMicMuted(true);
await rec.stop();                     // attaches the session and voice, takes a thumbnail
```

One recording per draft at a time: `startRecording()` throws while one is
running or stopping. `stop()` may be called more than once and every call
gets the same promise. The duration cap (`maxMs`, default 60 s) runs from
`startRecording()`, so it matches a clock the UI starts there. A Stop that
beats rrweb's load attaches no session.

Or what already happened, for a bug the user can't make happen again. With
`replayBuffer` the instance can keep the page's last moments in memory:

```ts
const tellfix = createTellfix({ transport, replayBuffer: true });
const stopReplay = tellfix.startReplay?.(); // from here on; stopReplay?.() forgets it
// ...the user hits a bug, and opens your form
if (tellfix.hasReplay?.()) await draft.attachReplay(); // the session, and a screenshot
```

Nothing is kept before `startReplay()`: call it once the visitor may report
(and has agreed to it, where you ask). Our widget calls it for you, only for a
visitor who can see the widget: after the project's access check, and with
`optIn` only once the user has opted in. `subscribeReplay()` says when
`hasReplay()` changes, and `replayWindowMs()` how much a replay covers at most.

> **New required fields.** `Recording.ready` (a promise that settles once the
> page is being recorded, and rejects if rrweb could not be loaded) and
> `SessionCapture.events` (how many rrweb events the log holds) are required
> on these exported types. Code that only reads them needs no change; code
> that builds a `Recording` or a `SessionCapture` by hand, such as a test
> double or a wrapper around `startSessionRecording`, has to add them:
> `ready: Promise.resolve()` and the event count (0 means nothing was
> recorded, and the draft attaches no session).

`DraftState` is what a UI renders from: `screenshotUrl`, `screenshotPending`,
`screenshotFailed`, `hasSession`, `hasVoice`, and `voice`: the clip a recording
caught, for playing it back before sending (make and revoke your own object URL
for it; `clearVoice()` drops it from the report). It is a new object on every
change, so `useSyncExternalStore` and friends can compare by reference.

> **New required members.** `DraftState.voice` and `Draft.clearVoice()` are
> required. Code that builds a `DraftState` or a `Draft` by hand, such as a
> test double, has to add `voice: null` and a `clearVoice` method. So is
> `Draft.attachReplay()`; a double without a replay buffer can reject.

## Privacy

What never leaves the page, whatever the options:

- What the user types: the text in every form field, hidden fields and picked
  file names included, and rich-text editors. Which boxes are ticked shows. No
  option turns this off.
- Secrets in addresses: the page's own, and every link, image, form, frame and
  inline style in a recording, plus the report's requests and steps. That is
  the value of a parameter with a secret name (`token`, `api_key`, `code`); a
  JWT, a known API key or a long random string under any name or in the path;
  and a short code or UUID after a word like `invite`, `reset` or `verify`.
  `redactUrl()` does the same for a host that logs addresses itself.
- Secrets in the page's text, its attributes, console lines, click labels and
  comments: JWTs, well-known API keys, card numbers, and the addresses above
  when they are written out. In recordings, also recovery codes in a box that
  says so ("Backup codes").
- In a recording, an attribute or `<meta>` tag whose name is secret
  (`data-api-key`, `csrf-token`).

What stays, because a developer needs it to find the record or the replay
needs it to draw the page: names, emails and all other text; numbers, slugs,
UUIDs and ids shorter than a token in addresses; build hashes in file names;
and the signature or site key an image's address needs to load. So a few
things can still get through: a short code in a path that says nothing about
it (`/x/AB12`), a recovery code with no such words near it, a secret split over
several elements. An unusually long record id (a Firebase user id, 32
characters of hex) is taken for a token. Put `.rr-mask` or `.rr-block` on what
must never be recorded.

For a host that shows regulated data, everything a report carries can be cut
down further. None of this is on by default.

```ts
createTellfix({
  transport,
  privacy: {
    maskAllText: true,           // recordings: every piece of text, not only .rr-mask
    maskTextSelector: ".phi",    // or just these elements (and their descendants)
    maskScreenshots: true,       // screenshots follow the same rules
  },
  // The last word before upload: scrub what you may not send, or return null
  // to send nothing (submit then rejects, so the UI doesn't claim it was sent).
  beforeSend: (report) => ({
    ...report,
    metadata: { ...report.metadata, url: report.metadata.url.split("?")[0], consoleErrors: [] },
  }),
});
```

Masked means the words in attributes too: `title`, `aria-label`, `alt`,
`placeholder`, a button's `value`, the usual tooltip attributes
(`data-tooltip`, `data-title`) and `mailto:` and `tel:` links. Other `data-`
attributes stay, since stylesheets select on them. A `.rr-block` element keeps
only its size and class.

With `maskScreenshots`, a screenshot boxes out `.rr-block` elements and covers
form field values and masked text, line by line. It is off by default because
some hosts block heavy elements from recordings only to keep them small.

`replayBuffer` records the page all the time it runs, so it is off unless you
turn it on. It masks exactly what a recording masks, stays in the page's memory
and is sent only when the user attaches it: never more than the last
`windowMs`, and nothing from before a quiet spell longer than that. When
`identify()` changes or clears the user, what was on the last one's screen is
forgotten. A report already being written keeps what was attached to it.

## Options

Everything else `createTellfix()` takes is opt-in or opt-out. Left out, each
behaves as it always has.

```ts
createTellfix({
  transport,
  consoleErrors: false,                 // never patch console.error; reports carry no errors
                                        // or a captureErrors() log started earlier, to keep the
                                        // errors from before the engine existed (it stops it on destroy)
  trail: { console: "all", network: false, ignore: ["/health"] },
                                        // the page's recent console messages and requests,
                                        // timed (errors and warnings, and every request's
                                        // method, address, status and time, by default; never
                                        // headers or bodies), and what the user clicked,
                                        // typed in and went to, never what they typed
                                        // (`actions: false` for none). false keeps none of
                                        // it; or a captureTrail() started earlier
  slowInteractions: false,              // don't time clicks and key presses. By default the
                                        // last 10 the page took 200 ms or more to answer (click
                                        // or keypress, the element's CSS path, how long, when)
                                        // go with bug reports; Safari can't time them and sends
                                        // none. Or a captureSlowInteractions() log started earlier
  recording: {
    audio: false,                       // record without the mic (no permission prompt)
    rrweb: { recordCanvas: true, sampling: { scroll: 150 } }, // more rrweb record() options
  },
  replayBuffer: { windowMs: 90_000 },   // let the user attach the page's last moments: at most
                                        // this much (true for 60 s; up to 120 s). Off by default.
                                        // Starts at startReplay(), see above
  screenshot: {
    maxScale: 1,                        // render at 1x instead of up to 2x (default 2)
    assetTimeoutMs: 3000,               // give up on a slow image or font sooner (default 6000)
    maxBytes: 2 * 1024 * 1024,          // redo a shot at 1x above this (default 5 MB)
  },
});

draft.startRecording({ audio: true }); // one recording can differ from the instance
```

`recording.rrweb` is laid over the engine's defaults, but it cannot loosen
privacy: `emit`, `packFn`, input masking and the `rr-` classes stay the engine's, and
text masking goes through `privacy`.

`replayBuffer` costs the page something while it runs. It loads rrweb without
waiting for a recording, and snapshots the whole page every `checkoutMs` (a
quarter of `windowMs`; at least 1 s, at most half), which on a page of tens of
thousands of elements takes the main thread 100 ms or more. A replay starts at
a snapshot, so it covers between `windowMs - checkoutMs` and `windowMs`; a
longer `checkoutMs` costs less and covers less. Memory is bounded: a page that
changes very fast keeps a shorter past.

## Loading the capture libraries

rrweb and modern-screenshot are most of the engine's weight, so they load on
the first capture (rrweb with `startReplay()`, if you use it), not with this
package. By default that is a dynamic
`import()`, which your bundler splits into chunks of their own. To load them
some other way (a CDN, a copy your app already ships), pass a `loader`:

```ts
import { createTellfix, type CaptureLoader } from "@tellfix/core";
import { record } from "rrweb";                 // already in your bundle
import { createContext, domToCanvas } from "modern-screenshot";

const loader: CaptureLoader = {
  recorder: async () => ({ record }),
  rasteriser: async () => ({ domToCanvas, createContext }),
};

const tellfix = createTellfix({ transport, loader });
tellfix.preloadCapture(); // e.g. when your feedback panel opens
```

Each function is called on every capture, so cache what you fetch (a module
`import()` already is). Tellfix's own `widget.js` uses this seam to fetch both
libraries as one sibling script.

## Transport

Core does not know about project keys or endpoints. `tellfixTransport()`
speaks the Tellfix backend's `/ingest` format. To send reports somewhere
else, implement the one-method interface:

```ts
import type { Transport } from "@tellfix/core";

const mine: Transport = {
  async send(report, signal) {
    const fd = new FormData();
    fd.append("json", JSON.stringify({ text: report.text, region: report.region, metadata: report.metadata }));
    if (report.screenshot) fd.append("screenshot", report.screenshot, "screenshot.png");
    const res = await fetch("/api/feedback", { method: "POST", body: fd, signal, headers: { Authorization: token } });
    return { id: (await res.json()).id };
  },
};
```

`Report` carries `text`, `region`, `metadata` (`CapturedMetadata` from
`@tellfix/shared`), the `screenshot`, `session` and `audio` blobs, and `attachments`, the files
the user picked: a transport of your own has to send those too.
The optional second argument is an `AbortSignal`. Pass it to `fetch` and
check it before retrying so `draft.cancel()` can stop the upload.

## Build your own

`createTellfix()` and `Draft` are one way to put the pieces together. The
pieces are exported too, for a host that wants its own pipeline: each is a
plain function, holds nothing between calls, and loads rrweb or
modern-screenshot only when it runs.

```ts
import {
  bakeMarks,
  captureErrors,
  captureMetadata,
  captureViewport,
  createAnnotations,
  cssPath,
  elementAt,
  startSessionRecording,
  type Mark,
} from "@tellfix/core";

// A screenshot of the page, minus your own panel.
const shot = await captureViewport({ exclude: panelEl, privacy: { maskScreenshots: true } });

// Marks baked onto it. Mark coordinates are viewport CSS pixels by default;
// pass { scale: 1 } for marks in an image's own pixels.
const box: Mark = { kind: "box", id: "1", color: "#ff4d4f", x: 40, y: 80, width: 200, height: 60 };
const baked = await bakeMarks(shot, [box]);

// What sits under the marks, as a CSS path.
const selector = cssPath(elementAt(140, 110, panelEl));

// Console errors from now on, and a snapshot of the page when you send.
const errors = captureErrors({ max: 50 });
const metadata = captureMetadata({ consoleErrors: errors.snapshot(), selector });
errors.stop(); // restores console.error once no log is listening

// A session recording, with marks drawn into the page so the replay shows them.
const rec = startSessionRecording({ maxMs: 30_000, audio: false, onAutoStop: () => void finish() });
const annotations = createAnnotations();
annotations.show(box);
async function finish() {
  const { session, audio } = await rec.stop(); // gzipped rrweb log, and narration if recorded
  annotations.clear();
  await myTransport.send({ metadata, screenshot: baked, session, audio: audio ?? undefined });
}
```

| Export | What it does |
|---|---|
| `captureViewport(options?)` | PNG of the viewport. `exclude`, `privacy`, `loader`, and the `screenshot` tuning. On a page shorter than the window, the space below it gets the page's background (`html`'s, else `body`'s, else white), as the browser shows it. |
| `bakeMarks(image, marks, { scale?, maxBytes? }?)` | Marks flattened onto an image, as a PNG. |
| `startSessionRecording(options?)` | rrweb recording, with or without the mic. `stop()` resolves `{ session, audio }`. |
| `startReplayBuffer(options?)` | The page's last moments, kept in memory: `windowMs`, `checkoutMs`, `privacy`, `rrweb`, `loader`. `snapshot()` (rrweb events, in parts that each start with a full snapshot), `hasEvents()`, `subscribe()`, `clear()`, `stop()`. |
| `createAnnotations()` | Marks drawn into the host page (`show`, `undo`, `remove`, `inView`, `clear`). |
| `captureErrors({ max? }?)` | A rolling buffer of console errors; `snapshot()`, `stop()`. |
| `captureTrail({ console?, network?, actions?, ignore?, privacy? }?)` | The page's recent console messages, requests and user actions, timed (`privacy` is the masking a click's label follows; `createTellfix` passes its own); `snapshot(until?)`, `hold(until?)` (keeps them aside and gives a reader, so later ones can't push them out), `stop()`. |
| `captureSlowInteractions({ max?, threshold? }?)` | The last 10 (`max`, at most 20) clicks and key presses the page took 200 ms or more to answer (Event Timing, worst moment of each; nothing on Safari); `snapshot(until?)`, `hold(until?)` (keeps them aside and gives a reader, like the trail's), `stop()`. |
| `captureMetadata(input?)` | URL, title, viewport, browser, plus identity, fields, selector, component, errors. |
| `elementAt(x, y, exclude?)`, `cssPath(el)` | The element under a point, and a CSS path to it. |
| `componentPath(el)` | On a React page, the element's component and its owners (`{ stack: ["SettingsPage", "SaveButton"], source? }`), with the file and line in a development build. Undefined elsewhere; never throws. |
| `startAudioRecording()` | A mic recording on its own (a voice note). |
| `preloadCapture(loader?)`, `defaultCaptureLoader` | Start loading the capture libraries early. |

## Rules

- Importing does nothing, and loads neither rrweb nor modern-screenshot.
  Only a call has effects, and `destroy()` undoes everything an instance set up.
- No module-level state, so two instances on one page do not share buffers.
  The shared things are the hooks on the page's own functions (each console
  method, `fetch`, `XMLHttpRequest`), installed when the first instance asks
  and removed when the last one goes. They only watch: the original runs
  first, its result comes back unchanged, and an error of ours is swallowed.
  A request is kept as method, address, status and time, never its headers
  or body, and the report's own upload is never on it.
- rrweb records for one caller at a time, so the page's recorder is shared too:
  a replay buffer steps aside while a session recording runs and goes on after
  it, and when two instances on a page keep one, the first records and the
  other waits for it to stop. A host that records with the same installed copy
  of rrweb itself should leave `replayBuffer` off.
- Privacy defaults in recordings: inputs and rich-text editors
  (`contenteditable`) are masked; `.rr-block`, `.rr-mask` and `.rr-ignore` on
  host elements are honoured. Addresses, text and attributes lose their
  secrets before an event is kept. More is opt-in, see Privacy.
