# @tellfix/svelte

Svelte 5 bindings for the Tellfix widget: `initTellfix()` in your root
layout's script puts the widget on the page while that layout is mounted, and
`useTellfix()` opens it from any component. Works in Svelte apps and in
SvelteKit.

An app installs one package, [`@tellfix/web`](../web/README.md), and gets these
bindings from its `/svelte` entry. This package is not published on its own:
the web package's build bundles it. This README is the reference for the
entry.

## Install

```sh
npm install @tellfix/web
```

`svelte` (5+) is a peer dependency, so the app's own copy is used.

## Use

```svelte
<!-- src/routes/+layout.svelte -->
<script lang="ts">
  import { initTellfix } from "@tellfix/web/svelte";

  let { data, children } = $props();

  initTellfix({
    projectKey: "pk_...",
    trigger: "manual",
    identity: () => (data.user ? { id: data.user.id, email: data.user.email, name: data.user.name } : null),
    fields: () => [{ label: "Plan", value: data.plan }],
  });
</script>

{@render children()}
```

```svelte
<!-- any component -->
<script lang="ts">
  import { useTellfix } from "@tellfix/web/svelte";

  const tellfix = useTellfix();
</script>

<button onclick={() => tellfix.open()}>Report a bug</button>
<button onclick={() => tellfix.start("feature")}>Request a feature</button>
```

`initTellfix()` takes what `init()` takes. `identity` and `fields` also take a
function that reads your runes (`$props`, `$state`, `$derived`): the widget
follows every change. It returns the same calls as `useTellfix()`:
`{ open, start, close, identify, setFields, enable, disable, isEnabled, setSentry }`, which do nothing until the
widget has started.

## How it behaves

- It must be called while a component initialises (its `<script>`), like
  `onMount`, because that is what it uses: the widget starts on mount and is
  destroyed when the component is. Svelte never runs `onMount` on the server,
  so a SvelteKit server render does nothing.
- A function `identity` is followed: a change reaches the next report, and
  going from a user to none (a sign-out) clears it. Given no user at all, it
  leaves alone an identity set with `useTellfix().identify()`. A function
  `fields` replaces the fields on each change. Values rebuilt with nothing
  changed call nothing.
- The other options are read once, when the widget starts.

## Why it is plain TypeScript

The package has no `.svelte` files, so it builds with `tsc` like the other
packages and needs no Svelte compiler. It follows runes through
`toStore()` from `svelte/store`, which runs the getter in an effect of
Svelte's own.

`bindSvelte(init, page)` is the whole package: `@tellfix/web` bundles it as its
`/svelte` entry, so it takes `init()` as an argument rather than importing
`@tellfix/web`.

## Tests

`pnpm -F @tellfix/svelte test` compiles small `.svelte` fixtures as they load
(`src/test-setup.ts`) and mounts them in jsdom over a stand-in for `init()`.
The e2e frameworks test installs the packed `@tellfix/web` into a SvelteKit
app, server rendering included, and sends a report from it.
