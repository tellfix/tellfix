# @tellfix/angular

Angular bindings for the Tellfix widget: `provideTellfix()` puts the widget on
the page for the life of the app, and `injectTellfix()` opens it from any
component or service.

An app installs one package, [`@tellfix/web`](../web/README.md), and gets these
bindings from its `/angular` entry. This package is not published on its own:
the web package's build bundles it. This README is the reference for the
entry.

## Install

```sh
npm install @tellfix/web
```

`@angular/core` and `@angular/common` (19+) are peer dependencies, so the
app's own copies are used.

## Use

```ts
// src/app/app.config.ts
import { inject, type ApplicationConfig } from "@angular/core";
import { provideTellfix } from "@tellfix/web/angular";
import { AuthService } from "./auth.service"; // yours

export const appConfig: ApplicationConfig = {
  providers: [
    provideTellfix(() => {
      const auth = inject(AuthService);
      return {
        projectKey: "pk_...",
        trigger: "manual",
        identity: () => {
          const user = auth.user(); // a signal
          return user ? { id: user.id, email: user.email, name: user.name } : null;
        },
      };
    }),
  ],
};
```

```ts
// any component
import { Component } from "@angular/core";
import { injectTellfix } from "@tellfix/web/angular";

@Component({
  selector: "app-report-button",
  template: `<button (click)="tellfix.start('screenshot')">Report a bug</button>`,
})
export class ReportButton {
  protected readonly tellfix = injectTellfix();
}
```

`provideTellfix()` takes what `init()` takes, or a function returning it that
runs in an injection context, so it can read your services. `identity` and
`fields` also take a signal, or a function that reads signals: the widget
follows every change.

`injectTellfix()` returns `{ open, start, close, identify, setFields, enable, disable, isEnabled, setSentry }` for
the page's widget. It is `inject(TELLFIX)`: the token is provided in root, so
it works with or without `provideTellfix()`, and a test can provide a
stand-in.

## How it behaves

- An environment initializer starts the widget when the app starts, in the
  browser only (`isPlatformBrowser`): under server rendering it does nothing.
  The widget is destroyed with the app's injector.
- A signal `identity` is followed: a change reaches the next report, and going
  from a user to none (a sign-out) clears it. A signal `fields` replaces the
  fields on each change. Values rebuilt with nothing changed call nothing.
- The other options are read once, when the widget starts.

## Why no decorators

Angular libraries are usually built with ng-packagr, because decorated classes
need the Angular compiler. This package is functions and an `InjectionToken`
only, so `tsc` builds it like the other packages, and it works in an app
compiled ahead of time with nothing for the app's build to link.

`bindAngular(init, page)` is the whole package: `@tellfix/web` bundles it as
its `/angular` entry, so it takes `init()` as an argument rather than
importing `@tellfix/web`.

## Tests

`pnpm -F @tellfix/angular test` starts a real application with
`createApplication()` (JIT, so `src/test-setup.ts` loads the compiler) over a
stand-in for `init()`. The e2e frameworks test installs the packed
`@tellfix/web` into an Angular app built ahead of time and sends a report from
it.
