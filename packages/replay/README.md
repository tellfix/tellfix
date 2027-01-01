# @tellfix/replay

Plays back a Tellfix session recording: the rrweb log the widget uploaded
as the `session` part, with the voice note lined up to it. Drop it into any
React admin that has the file URLs.

## Use

```tsx
import { SessionReplay } from "@tellfix/replay";
import "@tellfix/replay/styles.css";

<SessionReplay
  url={issue.session.url}          // the gzipped rrweb log
  audioUrl={issue.audio?.url}      // optional voice track
  vw={issue.metadata.viewport.width}
  vh={issue.metadata.viewport.height}
  credentials="include"            // RequestCredentials for the fetch; default "same-origin"
/>
```

The player takes its container's width; the frame keeps the recorded
viewport's (`vw` by `vh`) aspect ratio between 240 and 560 px high and scales
the recording to fit. On a narrow container (440 px or less) the timeline gets
a row of its own above the buttons.

Built in: play and pause, a timeline to seek, playback speed (1x, 1.5x, 2x),
Skip idle (on by default, off for a recording with a voice note), mute and
fullscreen. Pass `defaultSpeed={1.5}` (a `ReplaySpeed`) to start faster; it is
read once, on mount.

Fullscreen has no height limit. Where the browser has no fullscreen for the
player (an iPhone, an iframe without `allow="fullscreen"`), it covers the page
instead, at `z-index: 9999`.

### Keyboard

With focus on the player (it is a tab stop) or one of its controls:

| Key | Does |
| --- | --- |
| Space | play or pause |
| Left / Right | back or forward 5 s (1 s on the focused timeline) |
| `[` / `]` | slower or faster |
| M | mute the voice note |
| F | enter or leave fullscreen (Escape leaves it too) |

The keys only act while the player has focus, never while typing in a field
elsewhere on the page, and only these keys are taken: the page's own
single-key shortcuts still reach it.

## Theming

Everything visual is a custom property, with dark defaults. Set them on both
`.bb-replay` and `.bb-replay__error`: the error box sits beside the player, not
inside it.

```css
.bb-replay,
.bb-replay__error {
  --bb-replay-bg: #0a0a0a;
  --bb-replay-frame-bg: #000;
  --bb-replay-fg: #e5e5e5;
  --bb-replay-muted: #909090;
  --bb-replay-accent: #fff;
  --bb-replay-accent-hover: #d4d4d4;
  --bb-replay-accent-fg: #000;
  --bb-replay-error-bg: #211010;
  --bb-replay-error-fg: #f87171;
  --bb-replay-radius: 12px;
}
```

## Helpers

`parseSessionPayload(text)` reads the log's `{ v, events, audioOffsetMs? }`
and tolerates older logs without an offset. `formatClock(ms)` gives `m:ss`.

## Install

Inside this monorepo the package is consumed from source:

```json
{ "dependencies": { "@tellfix/replay": "workspace:*" } }
```

It is not on npm: the one Tellfix package for npm is the browser SDK,
[`@tellfix/web`](../web/README.md). Use this one from the repository.

## On its own

Any React app can play a recording it has kept: the `session` part of an
upload, saved as is. A gzipped log is unzipped, whatever its URL.

```tsx
import { createRoot } from "react-dom/client";
import { SessionReplay } from "@tellfix/replay";
import "@tellfix/replay/styles.css";

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <SessionReplay url="/reports/42/session.json.gz" audioUrl="/reports/42/audio.webm" vw={1280} vh={800} />,
  );
}
```

## Peer dependencies

`react` and `react-dom` 19+. `@rrweb/replay` (pinned to 2.1.0) and `lucide-react`
are ordinary dependencies and install with the package; a host never hands
the player a `Replayer` of its own, so it has no reason to share that copy.
