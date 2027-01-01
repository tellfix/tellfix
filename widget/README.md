# @tellfix/widget

Tellfix's own capture UI: the floating button, the markup step, the
recorder, the composer, and the feature-request form. Built on `@tellfix/core` and `@tellfix/react`.
Three ways in, one UI.

Adding Tellfix to an app from npm? Install
[`@tellfix/web`](../packages/web/README.md): it bundles this package
and the two under it, with `init()` and `<Tellfix />`. This one is not
published on its own. This
README is the reference for the script tag and for what the widget does.

## Script tag

For a page with no build step. Paste before `</body>`:

```html
<script src="https://app.tellfix.app/widget.js"
        data-project="pk_..."
        data-endpoint="https://app.tellfix.app/ingest"></script>
```

| Attribute | Values | Default |
|---|---|---|
| `data-project` | your project key | required |
| `data-endpoint` | where reports are POSTed | required |
| `data-mode` | `float` (our button) or `mount` (your own trigger) | `float` |
| `data-mount` | CSS selector of your trigger, with `data-mode="mount"` | |
| `data-position` | `bottom-right`, `bottom-left`, `top-right`, `top-left` | `bottom-right` |
| `data-draggable` | `off` keeps our button where `data-position` puts it. On, the visitor can move it to another corner, and that corner is remembered on your site | on |
| `data-theme` | `dark`, `light`, or `system` to follow the visitor's OS | `dark` |
| `data-locale` | The widget's language: `en`, `es`, `fr`, `de`, `pt`, `ja`, `nl`, `it`, or `auto` to follow the page's `<html lang>`, then the visitor's browser. Wins over the project's setting in the dashboard | the project's setting |
| `data-feature-requests` | `off` hides "Suggest a feature" in the chooser | on |
| `data-comments-for-agent` | `off` leaves comments unmarked for coding agents | on |
| `data-network` | Set to `off` to exclude the page's requests from bug reports | on |
| `data-console` | Set to `all` to include every console message in bug reports, not just errors and warnings | errors and warnings |
| `data-actions` | Set to `off` to exclude what the user clicked, typed in and went to from bug reports. What they typed is never included, and a click names a button only when its text isn't masked | on |
| `data-sentry` | Set to `off` to stop reading Sentry ids from `window.Sentry` | on |
| `data-opt-in` | `on` hides our button until the user opts in (see [Only for users who opt in](#only-for-users-who-opt-in)) | off |
| `data-opt-in-link` | `off` ignores `?tellfix=on` / `?tellfix=off` in the page address | on |

A loader that can only set a URL (a Google Tag Manager template's
`injectScript`, say) can give the same settings in the query string of `src`,
by the same names without `data-`, each value URL-encoded:

```html
<script src="https://app.tellfix.app/widget.js?project=pk_...&endpoint=https%3A%2F%2Fapp.tellfix.app%2Fingest&theme=system"></script>
```

An attribute wins over the same setting in the URL. The template itself is in
[`integrations/gtm/`](../integrations/gtm/README.md).

A loader that adds the tag itself, after the page has loaded, works the
same: a script of the page's own, a tag manager, or Segment's analytics.js
(`integrations/segment`). It sets these attributes on the tag it creates,
and the widget reads them from there, wherever the tag sits.

The tag publishes `window.Tellfix` with `open()`, `start(mode)`, `close()`,
`isTellfixEvent(e)` (see [Focus traps](#focus-traps)),
`identify({ id, email, name, phone })`, `setFields([{ label, value, type }])`
(your app's own details for every report; see the React package README),
`setSentry(source)` (see [Sentry](#sentry)), `enable()`, `disable()` and
`isEnabled()` (see [Only for users who opt in](#only-for-users-who-opt-in)).
It fires a `tellfix:submitted` event on `window` (`event.detail.id`) after
each report.

### Sentry

On a page that runs the Sentry browser SDK, each bug report carries the last
error event Sentry sent, the Session Replay and the trace, read when the user
takes the screenshot or stops the recording. Tellfix then links the report to
them in the dashboard, the CLI, the MCP server and every destination. Only
ids are read, never what an event holds. Feature requests carry none.

With the Loader Script or a CDN bundle, `window.Sentry` is read and there is
nothing to do. A bundled SDK isn't on `window`, so hand it over:

```ts
import * as Sentry from "@sentry/browser"; // or @sentry/react, @sentry/nextjs...
window.Tellfix.setSentry(Sentry);
```

For an SDK Tellfix can't call, pass the ids yourself:
`setSentry({ eventId, replayId, traceId, dsn })`. `setSentry(false)`, or
`data-sentry="off"` on the tag, turns it off. With the engine, the same goes
in the `sentry` option; add `sentryFeedback: true` to also file each report
in Sentry's own User Feedback beside the error (off by default: it sends the
user's words to Sentry).

Set your Sentry organization in the project's settings in Tellfix, and the
ids become links into sentry.io.

Sentry SDK v7 has no `getReplay()` or `getTraceData()`, so with it only the
event id and the DSN's organization and project come through.

### Errors from before the widget loads

A bug report carries the page's console errors and warnings (every level with
`data-console="all"`), its uncaught errors and its unhandled promise
rejections, the most recent ones, from the moment `widget.js` runs. To include
the ones from before that, such as an app that fails while it starts or a
script above the tag, paste this as the first thing in `<head>`:

```html
<script>!function(w,c){if(w.__tellfixEarly)return;var q=w.__tellfixEarly=[],o=c.error,a=function(k,v){q.off||q.length>=50||q.push([Date.now(),k,v])};q.error=o;c.error=q.patch=function(){try{a("c",[].slice.call(arguments))}catch(e){}return o.apply(c,arguments)};w.addEventListener("error",function(e){a("e",e.message)});w.addEventListener("unhandledrejection",function(e){a("r",e.reason)})}(window,console)</script>
```

It keeps up to 50 `console.error` calls, uncaught errors and unhandled
rejections in a buffer on the page until the widget loads, which reads them
once, oldest first, ahead of what comes after, and puts `console.error` back.
It changes nothing for the page: `console.error` still logs what it was given
and returns what it returned, and the snippet throws no errors of its own. A
page whose Content Security Policy blocks inline scripts adds
`'sha256-twWabJucWBJ8AVtzLisRFZuoZep72m8pFWf91TQbbMk='` to `script-src`
(it matches the snippet only as written here), or gives the script its nonce.
The dashboard's install pane and every install guide on the site show the
snippet too. Warnings and other levels are heard only from
when the widget loads. Without it, errors from before the tag are not in
reports. It works the same with `init()` from `@tellfix/web`.

A visitor who opens the site through a review link (`?tellfix_review=...`)
is named on every report they send, and a project can show the widget only
to them. The widget takes care of it; see
[docs/review-links.md](../docs/review-links.md).

### Apps that swap `<body>`

Turbo Drive, Livewire's `wire:navigate`, htmx's `hx-boost` and Astro's
`<ClientRouter />` navigate by replacing `<body>` (or its children) and run
the scripts in the new one. The widget moves its elements into each new body,
with whatever the user had open, and a second run of the tag does nothing, so
the page keeps one widget. Its elements carry `data-turbo-temporary`, so Turbo
leaves them out of the snapshots it caches. `mount()` does the same; call
`destroy()` to take it off the page for good.

### Your own buttons

Mark any element on the page with `data-tellfix` and a click on it opens the
widget, no script of your own needed. It works for elements your app renders
later too.

```html
<button data-tellfix="feature">Request a feature</button>
<button data-tellfix="screenshot">Report a bug</button>
```

| `data-tellfix` | Opens |
|---|---|
| `feature` | the feature-request form: what the user wants, typed or spoken, how much it matters, and an optional screenshot |
| `screenshot` | straight into marking up a screenshot |
| `record` | straight into a recording |
| `comment` | straight into comment mode on the live page |
| `open` (or empty) | the chooser |

The same from script: `window.Tellfix.start("feature")`.

### Only for users who opt in

Many apps want the report button for beta testers, staff or users who chose
to help, not in front of everyone. With `data-opt-in="on"` our button stays
hidden until the user opts in, and the widget remembers their choice on this
site:

```html
<script src="https://app.tellfix.app/widget.js"
        data-project="pk_..."
        data-endpoint="https://app.tellfix.app/ingest"
        data-opt-in="on"></script>

<label>
  <input type="checkbox" id="help-improve"> Help improve this app
</label>
<script>
  const box = document.getElementById("help-improve");
  box.checked = window.Tellfix.isEnabled();
  box.addEventListener("change", () =>
    box.checked ? window.Tellfix.enable() : window.Tellfix.disable());
  // another tab, or a ?tellfix= link, changed it
  window.addEventListener("tellfix:enabled-change", (e) => {
    box.checked = e.detail.enabled;
  });
</script>
```

- `enable()` opts the user in and shows our button. `disable()` opts them out,
  hides it, and closes the widget if it is open. `isEnabled()` says which.
- A link opts testers in with no setting of yours: send them to any page with
  `?tellfix=on` (or `?tellfix=off` to opt out). The widget takes the
  parameter out of the address, so a shared link doesn't opt the next person
  in. `data-opt-in-link="off"` turns the link off.
- The choice is kept in `localStorage` under `tellfix:opt-in:<project key>`,
  so it is per site and per project, and survives reloads and Turbo-style
  navigations. Where storage is blocked it lasts for the page.
- `tellfix:enabled-change` (`event.detail.enabled`) fires on `window` when it
  changes, in this tab or another.
- `open()`, `start()` and `data-tellfix` buttons still work for a user who
  hasn't opted in: they are your own deliberate "Report a bug", not our button.
- With `data-mode="mount"` there is no button of ours to hide, so the calls
  only remember the choice, for your own menu item to read.
- Until the user opts in, our screens are not drawn. Console errors and the
  page's recent requests are still kept in memory for the first report, as
  without opt-in; nothing leaves the browser until a report is sent.
### Moving the button

Our button sits in `data-position`'s corner to begin with. If it covers
something of yours (a chat bubble, a cookie banner, a bottom nav), the visitor
can drag it away: on release it snaps to the nearest corner, clear of the notch
and the home indicator, and the widget's panels open from there. The corner is
kept in the visitor's `localStorage` for your site, so it stays where they put
it on the next visit. A press that moves less than a few pixels is still a
click. Dropped back on `data-position`'s corner, the choice is forgotten. Someone who
can't drag picks a corner under "Move feedback button" in the chooser.

Turn all of this off with `data-draggable="off"`, `draggable={false}` on
`<TellfixWidget />`, or `draggable: false` in `mount()`'s options. A launcher of
your own (see [Replace one step](#replace-one-step)) is passed `onMove` when it
is on. The chooser then leaves the corners out, so offer a way to move yours
without dragging too (WCAG 2.5.7).

## Feature requests

Besides bug reports, the widget takes feature requests. The end-user says what
they are trying to do (typed, or as a voice note), can say how much it matters
(nice to have, important, blocking me) and can attach a marked-up screenshot.
It reaches the dashboard and your destinations as a feature request, with the
same reporter and app fields as a bug, and no console errors.

They reach the form three ways: "Suggest a feature" in our chooser (hide it
with `data-feature-requests="off"`, or `featureRequests={false}` on
`<TellfixWidget />` and `mount()`), a `data-tellfix="feature"` element, or
`start("feature")`. Hiding the chooser option leaves the other two working,
for an app that wants feature requests only from its own button.

## Form fields

A project can add up to 10 fields of its own to the bug and feature forms
(Settings, "Widget form fields"): a dropdown, short or long text, or a checkbox,
each optional or required. The widget reads them from the server, so the page
needs no change. Answers arrive with the report's other fields, after the ones
from `setFields()`; one whose label the page already uses is sent as
"Label (form)".

"Required" holds back Send in those two forms only. Comments, the browser
extension, the mobile SDKs and a report sent before the widget has heard from
the server don't ask, so treat an answer as something that can be missing.

## Comments on the live page

"Comment" in the chooser (or `data-tellfix="comment"`, `start("comment")`)
lets the user click any element, or select text, on the page as it is, and
write about it, or say it with a voice note, in a small popover anchored
there. After each send it stays in comment mode, so several comments can be
left in one go, each its own report; Done (or Esc) finishes. Tab to an element and press
Enter, or select text with the keyboard, to do the same without a mouse; Esc
stops. The comment goes out as a bug report with a screenshot (the element
boxed), the element's CSS selector, its name (`button "Save"`) and the quoted
text in `metadata.comment`. Text the masking rules hold back (form fields,
editors, `.rr-mask`, `.rr-block`, `maskTextSelector`, `maskAllText`) is never
quoted or named.

Comments are marked for coding agents (`metadata.forAgent`): `tellfix issue
list --for-agent` and the MCP `list_issues` tool (`for_agent: true`) list
only those, so an agent can take them first. Visitors aren't asked about
agents; the site decides, with `data-comments-for-agent="off"` or
`commentsForAgent={false}` to leave comments unmarked for triage.

Each comment sent leaves a numbered pin on its element for the rest of the
visit, on that page only. Pins follow the element as the page scrolls,
resizes or re-renders, and clicking one shows the comment. They are kept in
memory, never in the page's storage, so a reload clears them.

## In a React app

From npm, use `<Tellfix />` from `@tellfix/web/react` (see its README). Inside
this monorepo, the widget is also these two parts:

```tsx
import { TellfixProvider } from "@tellfix/react";
import { TellfixWidget, useTellfixWidget } from "@tellfix/widget";

<TellfixProvider transport={transport} identity={user}>
  <App />
  <TellfixWidget />                         {/* trigger="floating" | "manual", position, theme, locale, featureRequests, draggable, commentsForAgent */}
</TellfixProvider>

function ReportProblemButton() {
  const { open } = useTellfixWidget();      // anywhere under the provider
  return <button onClick={open}>Report a problem</button>;
}

function RequestFeatureButton() {
  const { start } = useTellfixWidget();
  return <button onClick={() => start("feature")}>Request a feature</button>;
}
```

`useTellfixWidget()` returns `{ isOpen, open, start, close }`. `open()` shows
our chooser. If your own UI already offers the choices, `start("screenshot")`,
`start("record")` or `start("feature")` goes straight into one. Recording
falls back to the chooser in a browser that cannot record (`canSessionRecord()`
from `@tellfix/core` tells you in advance).

`<TellfixWidget optIn optInScope="pk_..." />` keeps our launcher hidden until
the user opts in, as `data-opt-in` does for the script tag. The choice is
`optInChoice("pk_...")` from `@tellfix/core`: `enable()`, `disable()`,
`isEnabled()` and `subscribe()`. `optInLink={false}` ignores `?tellfix=on`.

The widget renders into a shadow root appended to `<body>`, wherever it sits
in your tree, so your styles cannot reach it and no ancestor's `overflow` or
`transform` can trap its panels. Your React is used; the package does not
bundle one. Clicks on the widget stop at its shadow host, so a menu your page
closes on an outside click stays open while the user reports it (a listener in
the capture phase still sees them).

### Focus traps

Keys are not stopped, but a modal of yours can still swallow them. Outside its
shadow root, a key typed in the widget has `event.target` set to the widget's
host element (`#tellfix-widget`), so a focus trap that cancels Space, Enter
and Tab aimed outside your modal cancels them in our composer too. That
happens most after a recording, when the composer opens over a modal the user
opened to reproduce the bug.

While a panel is open the host element carries `role="dialog"` and
`aria-modal="true"`, which traps that let other dialogs through already
respect. If yours doesn't, exempt the widget explicitly:

```ts
import { isTellfixEvent } from "@tellfix/widget";

document.addEventListener("keydown", (e) => {
  if (isTellfixEvent(e) || modal.contains(e.target as Node)) return;
  // ...your trap
}, true);
```

To match on the element instead, use `[data-tellfix-host]`. It covers the browser
extension's widget too, which has another id than ours (`TELLFIX_HOST_ID`). With the
script tag, the same check is `window.Tellfix.isTellfixEvent(e)`.

## Without React, from a bundler

```ts
import { mount } from "@tellfix/widget";
import { tellfixTransport } from "@tellfix/core";

const widget = mount({ transport: tellfixTransport({ endpoint, projectKey }), trigger: "manual" });
widget.open();
widget.start("feature");                     // or "screenshot", "record"
widget.identify({ id, email, name, phone });
widget.setFields([{ label: "Plan", value: "Pro" }]);
widget.destroy();
```

With `optIn: true` and `optInScope: projectKey`, our launcher waits until the
user opts in; `widget.enable()`, `widget.disable()` and `widget.isEnabled()`
work as on the script tag (see
[Only for users who opt in](#only-for-users-who-opt-in)).

## Compose your own

The widget is a flow over a handful of screens, and each one is yours to
replace or reuse. Three entry points, each importing only what it needs:

| Import | What's in it |
|---|---|
| `@tellfix/widget` | `<TellfixWidget />`, `mount()`, and the prop types. A few KB; the screens load on first open |
| `@tellfix/widget/ui` | every screen, the drawing and mic hooks, and the style helpers below |
| `@tellfix/widget/markup` | just the markup step: overlay, toolbar, mark shapes, `useDrawing`, `DraftMarkup`, and the style helpers |

Every screen is controlled. It takes its data as props and reports back
through callbacks, and none of them reads the widget's store or a Tellfix
instance, so it works outside our flow.

| Screen | What it is | Moves on with |
|---|---|---|
| `Launcher` | the floating button | `onClick` |
| `Chooser` | screenshot, record, or suggest a feature | `onScreenshot`, `onRecord`, `onFeature?`, `onMove?`, `onCancel` |
| `MarkupOverlay` | drawing on the frozen page | `onDone(marks)`, `onCancel` |
| `RecordOverlay` | the bar while a session records | `onStop` |
| `Composer` | a bug report's words and voice | `onSubmit(text, audio, email?, name?, attachments?, formFields?)`, `onCancel` |
| `FeatureComposer` | the feature-request form | `onSubmit(text, audio, importance, email?, name?, attachments?, formFields?)`, `onScreenshot`, `onRemoveScreenshot`, `onCancel` |
| `Result` | sending, sent or failed | `onClose` |

Their props are exported as `LauncherProps`, `ChooserProps` and so on, with
each field documented. Smaller pieces: `VoiceNote`, `BarRow`, `MarkShape`,
`MarkTextInput`, `MarkupToolbar`, `useDrawing` and `useMultibandVolume`.

### Replace one step

`components` swaps any step for your own component and keeps the rest of
ours. Here our markup and recording stay, and the composer is yours:

```tsx
import { TellfixWidget, type ComposerProps } from "@tellfix/widget";

function MyComposer({ screenshotUrl, capturePending, onSubmit, onCancel }: ComposerProps) {
  const [text, setText] = useState("");
  return (
    <div className="my-composer">
      <style>{myComposerCss}</style>
      {capturePending ? <Spinner /> : screenshotUrl && <img src={screenshotUrl} alt="" />}
      <textarea value={text} onChange={(e) => setText(e.target.value)} />
      <button onClick={() => onSubmit(text, null)}>Send</button>
      <button onClick={onCancel}>Cancel</button>
    </div>
  );
}

const components = { Composer: MyComposer };   // outside render, or it remounts

<TellfixWidget components={components} />
mount({ transport, components });              // same, without a React tree of yours
```

The slots are `Launcher`, `Chooser`, `MarkupOverlay`, `RecordOverlay`,
`Composer`, `FeatureComposer` and `Result`, typed as `WidgetComponents`. Each
gets the props of the built-in screen of the same name. Call its callbacks
to move the flow on: `onSubmit` sends the report and shows `Result`,
`onCancel` throws it away. The script tag takes no components, since it
brings its own React.

`Composer` and `FeatureComposer` also get the project's [form fields](#form-fields)
that you may want to show, as `formFields`. Pass the answers on as the last
argument of `onSubmit`, a list of `{ label, value }`: it is
`onSubmit(text, audio, email, name, attachments, formFields)` for a bug report and
`onSubmit(text, audio, importance, email, name, attachments, formFields)` for a
feature. Pass `undefined` for `attachments` when there are none.

Your component renders inside the widget's shadow root, so two things
follow. Your page's stylesheets don't reach it: bring its CSS along (a
`<style>` inside it, as above, or inline styles), or `createPortal` it out
to `document.body` to use your app's. And it starts from our reset
(Tailwind's preflight), so a `<button>` has no border or background until
you give it one.

### Markup on its own

The markup step works without the widget, over a core `Draft` or over any
image.

Over a draft, `DraftMarkup` starts the screenshot when it mounts and hands
the marks to `draft.markUp()`, which bakes them onto the shot in the
background. The draft needs the element to keep out of its screenshot, so
create the shadow host first:

```tsx
import { useTellfix } from "@tellfix/react";
import { TellfixShadow, createShadowHost, DraftMarkup } from "@tellfix/widget/markup";

function MarkItUp({ onDone }: { onDone: () => void }) {
  const tellfix = useTellfix();
  const [host] = useState(createShadowHost);
  const draft = useMemo(() => tellfix?.draft({ exclude: host.element }), [tellfix, host]);
  if (!draft) return null;
  return (
    <TellfixShadow host={host} theme="light">
      <DraftMarkup draft={draft} onDone={onDone} onCancel={() => draft.cancel()} />
    </TellfixShadow>
  );
}
// later: await draft.submit({ text }) sends the baked screenshot
```

Over a plain image, `MarkupOverlay` takes `screenshotUrl` and gives you the
marks. They are core `Mark`s in viewport CSS pixels over the full-viewport
image. `paintMarks(ctx, marks)` from `@tellfix/core` draws them
onto a canvas of your own.

```tsx
<TellfixShadow>
  <MarkupOverlay screenshotUrl={url} hint="Circle what to change" onDone={save} onCancel={close} />
</TellfixShadow>
```

To build your own surface, use `useDrawing({ color, onCommit })` for the
drag-to-draw, `MarkShape` to render a mark as SVG, and `MarkupToolbar` for
the tool row.

### Styles

The screens are styled by the widget's stylesheet, which is scoped to a
shadow root on purpose. It carries Tailwind's preflight and utility class
names that would reset or collide with your page, so there is no global
`.css` file. Two ways in:

- `<TellfixShadow theme>` renders its children into a shadow root on
  `<body>`, the same as the widget does: the stylesheet, the theme, and your
  page's CSS and outside-click listeners kept away. Pass `host` from
  `createShadowHost()` when you need the element first. This is what you
  want almost always.
- `widgetCss` is the stylesheet as a string, for a shadow root of your own.
  Render it in a `<style>` inside the root, around an element with the
  `bb-root` class (plus `dark` for the dark theme).

Your page's CSS stays out, global rules included: the shadow root keeps
your selectors away from the screens, and the host element it hangs from
(a `<div>` on `<body>`) is pinned with `all: initial !important`, so a
`div { display: flex; transform: ... }`, a `body > * { opacity: 0 }` or the
text styles your `<body>` passes down change nothing. Theme through
`::part(root)` (below); to hide the widget, set the `hidden` attribute on
`#tellfix-widget`, as a stylesheet rule no longer reaches it. Sizes are in
`rem`, so they still follow your `<html>` font size.
`widget/hostile.html` (`pnpm dev`, then `/hostile.html`) is a page of such
rules, and `e2e/tests/widget-isolation.spec.ts` checks the widget on it.

If you import a screen and never use `TellfixShadow` or `widgetCss`, the
stylesheet (about 40 KB, 10 KB gzipped) is left out of your bundle.

### Theming

Colours are CSS variables, the same design tokens the dashboard uses. The
container inside every Tellfix shadow root is the part `root`, so your page
can set the tokens from outside, in either theme. Every Tellfix host element
carries `data-tellfix-host`, while only the widget's own has the id
`#tellfix-widget`, so this themes all of them:

```css
[data-tellfix-host]::part(root) {
  --bg-brand: #6d28d9;        /* primary buttons, the launcher, the active tool */
  --bg-brand-hover: #5b21b6;
  --text-on-brand: #ffffff;
}
```

The surfaces (`--bg-elevated`, `--bg-background`), text (`--text-emphasis`,
`--text-default`, `--text-muted`) and borders (`--border-default`) work the
same way. `src/styles/tokens.css` lists them all.

`widget/compose.html` (`pnpm dev`, then `/compose.html`) is a dev page with
all of the above running: a composer override, the markup brick over a
draft and over an image, and a themed brand colour.

## Where things live

| Concern | Package |
|---|---|
| What gets captured and sent | `@tellfix/core` |
| Holding an instance in React | `@tellfix/react` |
| What the user sees | this package |

Reports go wherever the `Transport` sends them. `tellfixTransport()` is
Tellfix Cloud; see `@tellfix/core` for pointing one at your own backend.

## Build

`pnpm build` emits the script tag's files, which are served from one folder:
`dist/widget.js` (a few KB: it reads the tag, starts hearing the console and
requests, draws the launcher and publishes `window.Tellfix`),
`dist/widget-app.js` (React, the screens and their stylesheet, which
`widget.js` loads from beside itself the first time the widget opens),
`dist/widget-capture-screenshot.js` (modern-screenshot) and
`dist/widget-capture-record.js` (rrweb), which load as the widget opens, and
`dist/widget-capture.js` (both capture libraries, for a page still running a
`widget.js` from before this split). `widget.js` keeps its name; it asks for
each of the others with a hash of its contents (`widget-app.js?v=...`), so a
release busts caches, and inserts them as classic scripts from the same host,
with its own nonce, so a Content Security Policy that lets `widget.js` run
lets them run too. It also emits `dist/index.js`, `dist/ui.js` and
`dist/markup.js` (ES modules of the library entries, sharing their chunks,
with React and the other `@tellfix/*` packages external) and the `.d.ts`
files. The main entry is a few KB: the screens and their stylesheet are a
split chunk that `<TellfixWidget />` loads the first time the widget opens,
from its launcher or your `open()` or `start()` (at once with a
`components.Launcher` of your own, which needs the stylesheet). Inside
the monorepo the package is consumed from source; `@tellfix/web`'s build
bundles these ES modules. `react` and `react-dom` are peer
dependencies of the library; `widget-app.js` still bundles them.
