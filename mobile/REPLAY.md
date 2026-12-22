# Mobile steps, replay and crash context

These options are off by default. Choose them independently and update your
app's privacy notice and consent flow before enabling them. Use `optIn` to
wait for permission, then call `Tellfix.enable()`. Disable collection on
sign-out or withdrawal. Disabling clears the current history and schedules
removal of the local diagnostic checkpoint. Reports the user already sent
or queued retain their original retry policy.

| Option | Behavior while enabled |
| --- | --- |
| `trail` | Keeps the latest five minutes or 200 steps. Opening a report freezes the timeline. |
| `replay` on native, `replaySeconds` on wrappers | Offers **Start masked replay** in the chooser. The user must start it each time. The window is clamped to 30–60 seconds. |
| `crashContext` | Checks for a recent diagnostic and attaches it to the next report within 24 hours. |
| `crashPrompt` | Enables diagnostics and offers a report after an unexpected exit. Dismissing the prompt discards the pending diagnostic. |

Open the chooser with `Tellfix.open()`. After starting replay, reproduce
the bug, tap **Stop replay** and send or close to discard. The floating stop
control appears even with a manual trigger. Recording stays in the app,
ends on backgrounding, and has no audio track. A permission dialog pauses it.
Voice notes remain a separate choice. A replay, or a crash reported from the
prompt, is sent without capturing the current screen. A report opened any
other way keeps its screenshot and carries the pending crash as well.
The composer indicates which context is attached. No crash handler is installed.

## What the recording shows

The SDK samples the foreground app window about twice a second at up to 480
pixels on the long edge. It rasterizes solid container backgrounds, uses
opaque blocks for text, images and leaf views, and covers explicit masks
and password fields. It never copies the raw screen into a replay frame.
The Android encoder uses grayscale. Identical frames share one sample.
The compressed buffer is bounded by 121 frames and 8 MiB and resets on
size changes. Encoding creates a temporary H.264 MP4 on the device.
Android protected windows suppress capture. There is no switch to reveal
masked content. Ordinary, separately requested screenshots still use the
SDK's screenshot masks and may show unmasked text and images.

Custom drawing, videos, WebViews, Compose and Flutter can appear as a single
solid block. SwiftUI draws most content without views of its own, so it
appears as a white screen with the masks and any UIKit views on it. The SDK
cannot infer the controls inside any of these.
Enable the trail and call `Tellfix.setScreen` with a stable route name on
every transition. Use the navigation helpers on React Native and Flutter.
The dashboard overlays the route and eligible taps, even over an unchanged
frame. Those overlays come from the steps file. Downloaded MP4s and CLI
stills contain only masked frames. The player counts backwards from Stop,
so time spent composing does not affect alignment.

The SDK records native screen changes, tap coordinates in points or dp,
developer identifiers when available, native field edit events, merged
swipe directions, foreground and background transitions, connectivity
and explicit logs. Gesture direction is an inference. A drag can look
like a scroll. Text entry events contain no typed values. Mask sensitive
subtrees and use static identifiers. Accessibility labels, placeholders,
network requests and response bodies are excluded. Keep personal data out
of logs, error messages, route names and IDs. Screenshot masks cannot
scrub those strings or system diagnostics. Flutter sends taps and swipes
only through TellfixScope after checking transformed mask bounds, editable
areas and embedded platform views. It does not infer typed input from
Dart widgets. Native overlays outside the main window may be absent.

## Unexpected exits

With diagnostics enabled, the app keeps project and endpoint specific
checkpoints in private storage excluded from backup. They are written within
about four seconds of a change and not in the background. An idle iOS app
also notes the time every minute. On Android each process has its own. The
trail is included only if enabled. The last seconds may be missing. A diagnostic can outlive the process that reported it. Its steps
count back from the new report, with up to five minutes leading up to the
exit. Expired context is pruned when the SDK runs. Sending or queueing
consumes the attached diagnostic, also when a `beforeSend` hook removes it.
No report is sent automatically.

* Android 11 and later use the most recent matching process exit. Managed
  and native crashes include the system reason and description. ANRs can
  include up to 150,000 UTF-16 units of raw trace. Binary tombstones are
  omitted. A missing trace leaves an empty stack.
* iOS uses the MetricKit subscriber and past diagnostic payloads available
  to the iOS 15 deployment target. Match by build and diagnostic time
  interval against up to five prior checkpoints within a day. The reported
  time is an estimate. Delivery can be delayed or missing. A diagnostic
  received after the composer opened is eligible for a later report.
  Hangs are attached but never prompt, since the app recovered, and never
  replace a crash.
  Raw call stack JSON is capped at 150,000 bytes and may be truncated.
  No dSYM or R8 symbolication is performed.

The [ingest format](../packages/server/README.md) limits the JSON files
to 1 MiB each and the MP4 to 50 MiB. Native `beforeSend` hooks can remove
`events`, `crash` and `video`, or veto delivery. In React Native, set
`keepEvents`, `keepCrash` or `keepVideo` to false. Flutter has no hook in
Dart, so enable there only what every report may carry. Editing the title or
console log drops the original trail to prevent a second copy of the old
values reaching a ticket. Check that the edited report still has a capture.
The issue API, CLI, dashboard, MCP, webhooks and configured ticket destinations
may expose this information to people with access to the report.

## Local checks and release gates

The Views instrumentation test starts a replay through the chooser, taps
a masked view and changes the route. It reads the MP4 back to check duration,
mask color and lack of audio. For a repeatable sample, run the following in
`mobile/android` with an isolated emulator selected.

```sh
./gradlew :samples:views:connectedDebugAndroidTest \
  -Pandroid.testInstrumentationRunnerArguments.class=app.tellfix.sample.views.ReplayMeasurement \
  -Pandroid.testInstrumentationRunnerArguments.measureReplay=true
```

On a local Android 14 emulator, the Views sample moved a masked field
every 500 ms for 60 iterations in each run. The test records whole-process
CPU time and samples proportional set size every half second.

| Run | Elapsed | CPU | Initial PSS | Peak sampled PSS |
| --- | ---: | ---: | ---: | ---: |
| Replay off | 30,248 ms | 255 ms | 52,251 KiB | 52,644 KiB |
| Replay on | 30,285 ms | 493 ms | 57,190 KiB | 79,374 KiB |

Stop to composer took 918 ms including encoding and test interactions.
These are single runs in a debug app with different starting memory.
They include the test harness and do not measure physical device battery
use or establish a performance budget.

Before enabling this in a release, compare identical navigation and
scroll sessions with recording off and on, on a low-end Android phone
and an iPhone. Measure CPU, peak memory, dropped frames, encoding latency
and battery drain over repeated 30 s and 60 s runs. Exercise orientation
changes, backgrounding, secure fields, delayed MetricKit delivery and
permission withdrawal. Verify real crash and ANR records only in dedicated
test apps on isolated devices. Review the app's disclosures and store forms.

## Proposed hosted privacy text for review

When an app enables diagnostics, a report can include recent screen names,
taps, control identifiers, field edit activity, scrolling, app and network
state changes, and app logs. We do not collect typed values through field
edit events. App logs and diagnostic messages may contain personal data.
If you start a masked replay, the app keeps up to a minute of masked screen
layouts on your device. You can discard the recording before sending.
Voice notes are optional. After a crash, hang or forced exit, the app may
include system diagnostic details, version, build, a raw stack trace and
steps from the previous session in a report you send within 24 hours.
The project team and its connected tools may receive these attachments.

## Proposed changelog entry after release approval

Mobile reports can include recent steps, user-started masked replay and
system crash or hang details. The issue player shows screen names and taps.
The CLI saves steps and the crash file alongside other report attachments.
