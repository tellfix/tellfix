# @tellfix/vue

Vue 3 bindings for the Tellfix widget: a `<Tellfix>` component that puts the
widget on the page while it is mounted, and `useTellfix()` to open it from any
component. Works in Vue apps and in Nuxt.

An app installs one package, [`@tellfix/web`](../web/README.md), and gets these
bindings from its `/vue` entry. This package is not published on its own: the
web package's build bundles it. This README is the reference for the entry.

## Install

```sh
npm install @tellfix/web
```

`vue` (3.5+) is a peer dependency, so the app's own copy is used.

## Use

```vue
<!-- App.vue -->
<script setup lang="ts">
import { Tellfix, useTellfix } from "@tellfix/web/vue";
import { useAuthStore } from "./stores/auth"; // yours

const auth = useAuthStore();
const tellfix = useTellfix();
</script>

<template>
  <button @click="tellfix.open()">Report a bug</button>
  <button @click="tellfix.start('feature')">Request a feature</button>
  <RouterView />
  <Tellfix
    project-key="pk_..."
    trigger="manual"
    :identity="auth.user ? { id: auth.user.id, email: auth.user.email, name: auth.user.name } : undefined"
    :fields="[{ label: 'Plan', value: auth.plan }]"
    @submitted="(result) => console.log('report', result.id)"
  />
</template>
```

`<Tellfix>`'s props are what `init()` takes: `project-key` (or `transport`),
`endpoint`, `identity`, `fields`, `trigger`, `position`, `theme`,
`feature-requests`, `privacy`, `console-errors`, `trail`, `recording`,
`replay-buffer`, `screenshot`, `loader`, `before-send`, `opt-in`, `sentry` and `@submitted`,
among others. A bare attribute turns a boolean on (`<Tellfix opt-in />`);
bind it to turn it off (`:feature-requests="false"`).

`useTellfix()` returns `{ open, start, close, identify, setFields, enable, disable, isEnabled, setSentry }` for the
page's widget. It works in any component, under `<Tellfix>` or not, and the
calls do nothing until a `<Tellfix>` has mounted.

### Nuxt

Render `<Tellfix>` in `app.vue`. It renders nothing and starts the widget once
mounted, so it needs no plugin and no `<ClientOnly>`: the server render is
untouched.

## How the component behaves

- The widget starts in `onMounted` and is destroyed before unmount. `setup`
  also runs on the server, so nothing in it touches the page.
- `identity` and `fields` follow the props. A change reaches the next report.
  Dropping `identity` after it was set (a sign-out) clears it; a component never
  given one leaves alone an identity set with `useTellfix().identify()`. The
  `fields` prop owns the fields: dropping it clears them. An object literal in
  the template that is rebuilt with nothing changed calls nothing.
- A new `sentry` reaches the live widget, as `setSentry()` does.
- A new `project-key`, `endpoint` or `transport` starts a new widget, so keep
  a `transport` of your own in a const: an object literal in the template is
  a new one on every render. The other props are read when the widget starts.
- A page holds one widget, as with `init()`: a second `<Tellfix>` replaces the
  first.

## Why it takes `init()` as an argument

`bindVue(init, page, kinds)` is the whole package. `@tellfix/web` bundles this
package as its `/vue` entry, so this package cannot import `@tellfix/web`:
the entry (`packages/web/src/vue.ts`) hands it `init()`, the page's widget and
`init()`'s options, which become the props, each marked as a flag or a value.
A new option missing from that list, or a flag marked as a value, fails the
web package's typecheck.

## Tests

`pnpm -F @tellfix/vue test` mounts the component in jsdom over a stand-in for
`init()`, and renders it on the server. The e2e frameworks test installs the
packed `@tellfix/web` into a Vue app and a Nuxt app and sends a report from
each.
