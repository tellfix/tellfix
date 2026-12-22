# @tellfix/react

React bindings for `@tellfix/core`: a provider that owns one instance, and
hooks that read it. The `react-redux` to core's `redux`. No UI lives here;
for Tellfix's own widget see `@tellfix/widget`.

An app installs one package,
[`@tellfix/web`](../web/README.md), and gets these bindings from
its `/react` entry. This README is the reference for the provider and hooks.

## Install

Inside this monorepo the package is consumed from source. `react` (19+) is a
peer dependency, so a host ends up with one copy.

```json
{ "dependencies": { "@tellfix/react": "workspace:*" } }
```

It is not published on its own: the one Tellfix package for npm is
[`@tellfix/web`](../web/README.md), which bundles it and exports it as
`@tellfix/web/react`.

## Use

```tsx
import { TellfixProvider, useTellfix, useDraft } from "@tellfix/react";
import { tellfixTransport } from "@tellfix/core";

// Keep the transport stable: a new one means a new instance.
const transport = tellfixTransport({ endpoint, projectKey });

export function Root() {
  return (
    <TellfixProvider
      transport={transport}
      identity={{ id: user.id, email: user.email, name: user.name, phone: user.phone }}
      fields={[
        { label: "Plan", value: account.plan, highlight: true },
        { label: "Account ID", value: account.id, type: "id" },
      ]}
    >
      <App />
    </TellfixProvider>
  );
}
```

`identity` is who is reporting, and `fields` are your app's own details,
whatever you want next to every report. The dashboard shows both in the
report's "Reported by" card: the person's name, email and phone, then your
fields with your labels, in your order. Adding one needs no change in
Tellfix. `type` is optional: `email`,
`phone` and `url` become links, and `id` or anything else is
text. `highlight: true` also puts a field's value under the person's name, for
the one or two details that say where a report came from. Up to 30 fields,
labels up to 60 characters, values up to 500.

Your own UI on top of the engine:

```tsx
function FeedbackPanel() {
  const tellfix = useTellfix();           // null on the server and the first render
  const panel = useRef<HTMLDivElement>(null);
  const draft = useMemo(() => tellfix?.draft({ exclude: panel.current ?? undefined }), [tellfix]);
  if (!draft) return null;
  return <Panel ref={panel} draft={draft} />;
}

function Panel({ draft }: { draft: Draft }) {
  const state = useDraft(draft);            // re-renders on every change
  return state.screenshotPending ? <Spinner /> : <img src={state.screenshotUrl ?? ""} />;
}
```

The provider takes the rest of `createTellfix()`'s options as props, all
optional and all off-by-default changes:

```tsx
<TellfixProvider
  transport={transport}
  consoleErrors={false}                       // never patch console.error
  trail={{ console: "all", network: false }}  // every console level, no requests
  recording={{ audio: false }}                // record without the mic
  replayBuffer                                // let the user attach the last 60 s (core README)
  screenshot={{ maxScale: 1 }}                // 1x screenshots
  loader={loader}                             // your own way of loading rrweb / modern-screenshot
>
```

## Build your own

You don't need a `Draft` to use the engine. The capture primitives from
`@tellfix/core` are plain functions, so a component can call them
directly, with or without a provider:

```tsx
import { bakeMarks, captureViewport, type Mark } from "@tellfix/core";

function ShareScreenButton({ marks, onShot }: { marks: Mark[]; onShot: (png: Blob) => void }) {
  const panel = useRef<HTMLButtonElement>(null);
  const share = async () => {
    // the page as it is, minus this button, with the marks on it
    const shot = await captureViewport({ exclude: panel.current ?? undefined });
    onShot(await bakeMarks(shot, marks));
  };
  return <button ref={panel} onClick={share}>Share my screen</button>;
}
```

See the core README's "Build your own" for every primitive: recordings,
annotations, console errors, metadata and element helpers.

## How the provider behaves

- The instance is created in an effect and destroyed in the cleanup. That
  keeps a server render side-effect free and leaves exactly one instance
  under StrictMode's mount-unmount-mount. The cost is one render in which
  `useTellfix()` is `null`.
- `identity` changes call `identify()`, and `fields` changes call
  `setFields()`, on the live instance. The `fields` prop owns the instance's
  fields: dropping it clears them. Dropping `identity` after it was set (a
  sign-out) clears the identity; a provider never given one leaves an
  identity set with `useTellfix()?.identify()` alone. `sentry` changes call
  `setSentry()`; dropping it goes back to reading `window.Sentry`.
  `onSubmitted` and `beforeSend` may change
  freely. `privacy`, `consoleErrors`, `sentryFeedback`, `recording`, `replayBuffer`,
  `screenshot` and `loader` (see the core README) are read when the instance is created.
  Only a new `transport` rebuilds the instance.
- `<TellfixProvider tellfix={instance}>` provides an instance you created
  and own. Shells outside React (the script-tag bundle) use this.
- When the user marks part of the page, the report names the React component
  under the marks and the components that rendered it, e.g.
  `SettingsPage › BillingCard › SaveButton (src/billing/Card.tsx:42)`. The
  file and line come only from a development build (React 16 to 19). A
  production build has no source and usually minified names (`a › b`); keep
  real names with your bundler's option to keep function names (esbuild's
  `keepNames`, Terser's `keep_fnames`) or by setting `displayName`. This
  reads React's internals the way React DevTools does, works with any React
  page (the script tag too), and is left out silently where it can't.
