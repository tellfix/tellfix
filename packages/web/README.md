# @tellfix/web

From npm version 0.5.1, you can use the SDK under [MIT](LICENSE) in
commercial and closed-source apps with Tellfix Cloud or your own server.
Keep the licence and [third-party notices](THIRD_PARTY_NOTICES) when
redistributing the SDK. The npm 0.5.0 package has hosted-only terms.

The Tellfix web SDK in one package. Install it once and import the entry that
fits your app; every entry is the same version of the same code.

| Import | For | What it gives |
|---|---|---|
| `@tellfix/web` | any app with a bundler (plain TypeScript, Astro, anything else) | `init()`, which puts the widget on the page and returns a handle |
| `@tellfix/web/react` | React, Next.js (App and Pages Router), React Router | `<Tellfix />` and `useTellfix()` |
| `@tellfix/web/vue` | Vue 3, Nuxt | `<Tellfix />` and `useTellfix()` |
| `@tellfix/web/svelte` | Svelte 5, SvelteKit | `initTellfix()` and `useTellfix()` |
| `@tellfix/web/angular` | Angular 19+ | `provideTellfix()`, `injectTellfix()` and `TELLFIX` |
| `@tellfix/web/core` | a feedback UI of your own | the capture engine: screenshots, marks, recording, the `Transport` |
| `@tellfix/web/ui`, `/markup` | your own flow from our screens | every screen, and the markup step on its own |
| `@tellfix/web/build`, `/names-loader` | your build config (Vite, Next.js, webpack) | keeps React component names in a production build: see [Component names in production builds](#component-names-in-production-builds) |

A page with no build step uses the script tag instead, which needs no
install: see the [install guides](https://tellfix.app/install). All of them open the same widget
and take the same calls: `open`, `start`, `close`, `identify`, `setFields`,
`setSentry`.

## Install

```sh
npm install @tellfix/web
```

`react` and `react-dom` (19+) are peer dependencies: the widget's own UI is
React, rendered in a shadow root. A React app's copy is used. In an app with
none, npm and pnpm install them alongside, and `init()` fetches them with the
widget, outside your app's first load. `vue`, `svelte`, `@angular/core` and
`@angular/common` are optional peers: an app has the one its entry needs, and
npm installs none of the others.

Inside this monorepo the package is consumed from source:

```json
{ "dependencies": { "@tellfix/web": "workspace:*" } }
```

## Any app: `init()`

```ts
import { init } from "@tellfix/web";

const tellfix = init({
  projectKey: "pk_...",                        // from your dashboard; the only required option
  identity: { id: user.id, email: user.email, name: user.name },
  fields: [{ label: "Plan", value: "Pro" }],   // your app's own details, on every report
  trigger: "floating",                         // or "manual": no button of ours, you open it
  position: "bottom-right",                    // bottom-left, top-right, top-left
  theme: "system",                             // dark (default), light, system
  featureRequests: true,                       // "Suggest a feature" in the chooser
  optIn: false,                                // true: our button waits until the user opts in
  draggable: true,                             // false: visitors can't move the button to another corner
});

tellfix.open();                                // the chooser
tellfix.start("feature");                      // or "screenshot", "record", "comment": skips the chooser
tellfix.close();                               // a report the user has written in waits for the next open()
tellfix.identify({ id, email, name, phone });  // after sign-in
tellfix.identify(null);                        // after sign-out
tellfix.setFields([{ label: "Plan", value: "Team" }]);
tellfix.setSentry(Sentry);                     // your Sentry SDK; see below
tellfix.enable();                              // opt this user in (with optIn: our button shows)
tellfix.disable();                             // opt out: our button hides, an open widget closes
tellfix.isEnabled();                           // for your "Help improve this app" toggle
tellfix.destroy();                             // off the page for good
```

### Sentry

If the app runs Sentry, give Tellfix its namespace and each bug report
carries the last Sentry error event, the Session Replay and the trace, linked
in Tellfix and in every destination. Only ids are read, never an event's
contents:

```ts
import * as Sentry from "@sentry/browser"; // or @sentry/react, @sentry/nextjs, @sentry/vue...

const tellfix = init({ projectKey: "pk_...", sentry: Sentry });
```

`window.Sentry` (the Loader Script, the CDN bundles) is read without this.
`sentry: false` turns it off; `sentry: { eventId, replayId, traceId, dsn }`
passes ids by hand. `sentryFeedback: true` also files each report in
Sentry's User Feedback, beside the error; it is off by default because it
sends the user's words to Sentry. In React, `<Tellfix sentry={Sentry} />`.
Set your Sentry organization in the project's settings in Tellfix to turn the
ids into links. Sentry SDK v7 has no `getReplay()` or `getTraceData()`, so
with it only the event id and the DSN's organization and project come
through.

Call it once, when your app starts. The handle works at once: `init()`
fetches the widget's code as a chunk of its own, and calls made before it has
arrived are kept and run in order. Reports go to Tellfix Cloud; `endpoint` sends them to another address. The rest of
what the engine takes (`privacy`, `beforeSend`, `onSubmitted`, `consoleErrors`,
`trail`, `slowInteractions`, `sentry`, `sentryFeedback`, `recording`, `replayBuffer`, `screenshot`, `loader`) goes in the same object: see the
[install guides](https://tellfix.app/install).

`replayBuffer: true` adds "Attach last 60s" to the widget, for a bug the user
can't make happen again. While it is on, the page is recorded all the time, in
memory only, with the masking recordings have, and only for visitors who can
see the widget (with `optIn`, those who opted in). Nothing is sent unless the
user picks it. `{ windowMs: 90_000 }` keeps another length, up to 120 seconds.
It is off by default, since it loads rrweb at once and snapshots the page every
few seconds; the [core README](https://github.com/tellfix/tellfix/tree/main/packages/core#options)
says what that costs. The script tag can't turn it on: use `init()`.

Bug reports carry the page's console errors and warnings, uncaught errors and
unhandled rejections from the moment `init()` runs. For the ones from before,
paste the one-line snippet from
[Errors from before the widget loads](https://tellfix.app/install/html) as the
first thing in your HTML's `<head>`: `init()` reads what it kept.

Bug reports also carry the page's last 10 slow interactions: each click or key
press it took 200 ms or more to answer, with the element's CSS path, how long
it took and when, so "it froze when I clicked Save" comes with evidence. They
come from the browser's Event Timing API, which also keeps the ones from
before `init()` ran; Safari has none, and sends none. `slowInteractions: false`
turns it off.

When the project turns on **Show fixed notice in the widget**, a bug report
sent from this browser that is later resolved shows "Fixed since you reported
it" in the widget on the next visit. The widget keeps the ids of the last 20
bug reports it sent in `localStorage` to ask about them.

On a server there is no page, so `init()` returns a handle that does nothing.
Code that runs in both places (a Nuxt plugin, a SvelteKit layout) can call it
as it is. A call with no `projectKey` logs an error and returns the same
handle, so a missing setting never takes your page down. So does a widget
chunk that fails to load: one error in the console, and the handle's calls do
nothing.

A page holds one widget. If `init()` runs again, as it does when the module
that calls it hot reloads, the earlier widget is taken off the page and the
new one starts with the new options.

`init()` has no `data-tellfix` buttons, which are the script tag's: open the
widget from your own handlers with `tellfix.open()` and `tellfix.start()`. A
focus trap of yours can tell the widget's events by its host element, which
carries `data-tellfix-host` (and the id `tellfix-widget`).

Vue, Svelte and Angular have entries of their own (below), which start the
widget with your app's lifecycle and take it off with it.

### Only for users who opt in

With `optIn: true` our button stays hidden until the user opts in, for an app
that wants it only for beta testers, staff or users who chose to help. The
choice is remembered on this site, per project key (`localStorage`, key
`tellfix:opt-in:<project key>`; for the page only where storage is blocked).

- `enable()`, `disable()` and `isEnabled()` answer at once, before the
  widget's code has arrived. Without `optIn` they only remember the choice.
- `?tellfix=on` or `?tellfix=off` in the page address opts the user in or
  out, and is taken out of the address. `optInLink: false` turns that off.
- `tellfix:enabled-change` (`event.detail.enabled`) fires on `window` when the
  choice changes, in this tab or another, so your toggle stays in step.
- `open()` and `start()` still work for a user who hasn't opted in.
- Until the user opts in, the widget's screens are not downloaded. Console
  errors and requests are still kept in memory for the first report.

## React and Next.js

```tsx
import { Tellfix, useTellfix } from "@tellfix/web/react";

export function Root() {
  return (
    <>
      <App />
      <Tellfix projectKey="pk_..." identity={user} fields={[{ label: "Plan", value: account.plan }]} />
    </>
  );
}

function ReportProblemButton() {
  const { open } = useTellfix();              // anywhere on the page
  return <button onClick={open}>Report a problem</button>;
}

function RequestFeatureButton() {
  const { start } = useTellfix();
  return <button onClick={() => start("feature")}>Request a feature</button>;
}
```

`<Tellfix />` is the engine and our widget in one component, and it takes what
`init()` takes. Render it once. It does not have to wrap your app:
`useTellfix()` returns `{ isOpen, open, start, close, enabled, enable, disable }`
for the page's widget from any component, and does nothing until a
`<Tellfix />` has mounted.

`<Tellfix projectKey="pk_..." optIn />` keeps our button hidden until the user
opts in, as `init({ optIn: true })` does (see
[Only for users who opt in](#only-for-users-who-opt-in)):

```tsx
function HelpImproveToggle() {
  const { enabled, enable, disable } = useTellfix();
  return (
    <label>
      <input type="checkbox" checked={enabled} onChange={(e) => (e.target.checked ? enable() : disable())} />
      Help improve this app
    </label>
  );
}
```

`identity` and `fields` follow your props. A change reaches the next report,
and dropping `identity` (a sign-out) clears it, so the next user's reports
never carry the previous account's name. A new `projectKey`, `endpoint` or
`transport` starts a new engine.

### Next.js App Router

The entry is marked `"use client"`, so a server component renders it with no
wrapper file of your own:

```tsx
// app/layout.tsx
import { Tellfix } from "@tellfix/web/react";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser();
  return (
    <html lang="en">
      <body>
        {children}
        <Tellfix projectKey="pk_..." identity={user ?? undefined} />
      </body>
    </html>
  );
}
```

A server component can pass only plain values: `projectKey`, `endpoint`,
`identity`, `fields`, `trigger`, `position`, `theme`, `locale`, `featureRequests`, `draggable`,
`optIn`, `optInLink`, `privacy`. The ones that are functions or components (`beforeSend`,
`onSubmitted`, `components`, `transport`, `loader`) need a client component:
put `<Tellfix />` in a file of yours that starts with `"use client"` and pass
them there. `useTellfix()` is a hook, so the buttons that call it are client
components too.

On the Pages Router, `<Tellfix />` goes in `pages/_app.tsx` beside
`<Component />`.

### Component names in production builds

A report names the React components under what the user marked, such as
`SettingsPage › BillingCard › SaveButton`. React knows a component only by
its function's name, and a production build's minifier renames functions, so
without help a production report says `a › b`. `@tellfix/web/build` keeps
the names. It runs in your build, never in the page. It adds
`Component.displayName = "Component"` after each component that one of your
`.jsx` or `.tsx` files declares at its top level. A minifier leaves strings
alone, so the names survive. Files in `node_modules` and `"use server"`
files are left out, and a `displayName` you set yourself is kept.

Vite (`vite build` only; `vite dev` keeps names anyway):

```ts
// vite.config.ts
import react from "@vitejs/plugin-react";
import { tellfixNames } from "@tellfix/web/build";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [react(), tellfixNames()] });
```

Next.js 16 or later, with Turbopack (the default) or `next build --webpack`.
It wraps your config, an object or a function of the phase, and adds a
loader for your own files in the browser bundle of a production build. On a
Pages Router page with `getServerSideProps`, `getStaticProps` or
`getStaticPaths`, only the components the page exports are named, so nothing
those functions use alone is pulled into the browser bundle:

```ts
// next.config.ts
import type { NextConfig } from "next";
import { withTellfixNames } from "@tellfix/web/build";

const nextConfig: NextConfig = {
  // your config
};

export default withTellfixNames(nextConfig);
```

webpack, or anything else that runs webpack loaders:

```js
// webpack.config.js, in module.rules
{ test: /\.[jt]sx$/, exclude: /node_modules/, enforce: "pre", use: ["@tellfix/web/names-loader"] }
```

`tellfixNames({ include: /\.(jsx|tsx|js)$/ })` also names components in other
files, such as `.js` files that contain JSX. Only components declared at the
top level of a module are named: one made inside a function, or written by a
factory such as `styled.div`, keeps whatever name the minifier gives it.
Name those by hand: `Card.displayName = "Card"`.

You can also keep names with your bundler's own settings and no plugin. This
keeps every function's name, your dependencies' too, so the bundle grows more:
in Vite 8, `build.rolldownOptions.output.keepNames: true`; in Vite 7 or
earlier and esbuild, `keepNames: true`; with Terser, `keep_fnames: true` and
`keep_classnames: true`.

## Vue and Nuxt

```vue
<script setup lang="ts">
import { Tellfix, useTellfix } from "@tellfix/web/vue";

const tellfix = useTellfix();
</script>

<template>
  <button @click="tellfix.open()">Report a problem</button>
  <Tellfix project-key="pk_..." :identity="user" />
</template>
```

`<Tellfix>`'s props are `init()`'s options. It starts the widget once
mounted, so a Nuxt server render does nothing and needs no plugin. See
[packages/vue](../vue/README.md).

## Svelte and SvelteKit

```svelte
<!-- src/routes/+layout.svelte -->
<script lang="ts">
  import { initTellfix } from "@tellfix/web/svelte";

  let { data, children } = $props();
  initTellfix({ projectKey: "pk_...", identity: () => data.user });
</script>

{@render children()}
```

`useTellfix()` opens it from any component. `identity` and `fields` may be
functions that read runes, and the widget follows them. It starts on mount, so
the server render does nothing. See [packages/svelte](../svelte/README.md).

## Angular

```ts
bootstrapApplication(App, {
  providers: [provideTellfix(() => ({ projectKey: "pk_...", identity: inject(AuthService).user }))],
});

export class ReportButton {
  protected readonly tellfix = injectTellfix(); // tellfix.start("screenshot")
}
```

`identity` and `fields` may be signals, and the widget follows them. Under
server rendering it does nothing. No decorators, so it needs no Angular
compiler of its own. See [packages/angular](../angular/README.md).

## A UI of your own

Everything the engine, the React bindings and the widget export is here:

```tsx
import { createTellfix, captureViewport, type Transport } from "@tellfix/web/core";
import { Composer, TellfixShadow } from "@tellfix/web/ui";
import { DraftMarkup, MarkupOverlay } from "@tellfix/web/markup";
import { TellfixProvider, useDraft, useTellfixEngine } from "@tellfix/web/react";
```

- `/core` is the engine: `createTellfix()`, `Draft`, the
  capture primitives, and `Transport` for a backend of your own. No React.
- `/ui` and `/markup` are the widget's screens, each controlled by props and
  callbacks. To replace one step and keep the rest of ours, pass
  `components={{ Composer: MyComposer }}` to `<Tellfix />` or `init()`.
- `useTellfixEngine()` is the engine under the nearest `<Tellfix>` or
  `<TellfixProvider>` (`null` on the server and on the first render), and
  `useDraft(draft)` re-renders on every change to a draft.

They come from the Tellfix engine, React bindings and widget, which are not
on npm on their own: this package bundles them.

## What loads when

The main entry adds next to nothing to your bundle: `init()` fetches the
widget, and React with it, as a chunk of their own once your page is up. In an
app built with Vite it added about 2 KB gzipped to the first load, including
the log that keeps console errors from the moment `init()` runs. `/react` is for an app that has React already, and adds the
launcher's few KB to it.

After that both are the same. The screens and their stylesheet are another
chunk, fetched when the widget first shows; rrweb and modern-screenshot are
fetched on the first capture. A page view that never files a report pays for
neither. Only `/ui` and `/markup` bring the screens into your bundle up front.

## Where things live

| Concern | Where |
|---|---|
| What a host installs and imports | this package, the only one for npm |
| What gets captured and sent | `packages/core` |
| Holding an instance in React | `packages/react` |
| The Vue, Svelte and Angular entries | `packages/vue`, `packages/svelte`, `packages/angular`, each given `init()` by `src/<framework>.ts` here |
| What the user sees, and the script tag | `widget` |

## Build

`pnpm build` bundles core, react, vue, svelte, angular, shared and the
widget's ES build into `dist/` with Vite, one file per entry plus shared
chunks, leaving out only what a host installs: `react`, `react-dom`, `rrweb`,
`modern-screenshot` and the optional framework peers. Their
`.d.ts` files are copied to `dist/types/`, and `scripts/bundle-types.mjs` fails
the build if anything in `dist/` still imports `@tellfix/*`. The published
package's `exports` point at `dist/` (`publishConfig`). `dist/react.js` keeps
`"use client"` as its first statement.

## Tested in each framework

`pnpm -F @tellfix/e2e e2e:frameworks` packs this package into the tarball npm
would serve and installs it into a small app per framework (`e2e/frameworks/apps`:
React, Next.js, React Router, Vue, Nuxt, SvelteKit, Astro, Angular and plain
TypeScript, plus a page with the script tag). Each app is written the way its
install guide says, built for production and served; a browser then opens the
widget from the app's own button and sends a report, and the test finds it in
the dashboard with the signed-in user and the screenshot on it. One more app
builds a flow of its own from `/core`, `/ui` and `/markup`, so every entry of
the package is run from the tarball. It needs Postgres and a Playwright
browser, as the other browser tests do, and npm.

The apps pin their dependencies to exact versions and carry no lockfiles.
What they pull in beneath those is fixed by a date instead: every install
resolves against the registry as of `REGISTRY_AS_OF`
(`e2e/frameworks/apps.ts`), so two runs build the same apps. To move an app
to a newer version, change the pin and move the date past its release.
