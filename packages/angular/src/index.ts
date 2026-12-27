// @tellfix/angular - Angular bindings for the web SDK's init():
// provideTellfix() puts the widget on the page for the life of the app, and
// injectTellfix() reaches it from any component or service.
//
// Functions and an InjectionToken, no decorators, so it needs no Angular
// compiler: built with tsc, it works in an app compiled ahead of time. It
// takes init() as an argument rather than importing @tellfix/web, which
// bundles this package as its /angular entry: the dependency runs one way
// only. Hosts import it from there (`@tellfix/web/angular`).

import { isPlatformBrowser } from "@angular/common";
import {
  DestroyRef,
  InjectionToken,
  PLATFORM_ID,
  effect,
  inject,
  makeEnvironmentProviders,
  provideEnvironmentInitializer,
  type EnvironmentProviders,
} from "@angular/core";
import type { Identity, ReportField } from "@tellfix/core";
import {
  read,
  syncFields,
  syncIdentity,
  type BoundOptions,
  type DistributiveOmit,
  type Live,
  type TellfixControls,
  type TellfixHandle,
} from "@tellfix/core/bindings";

export type { BoundOptions, Live, TellfixControls, TellfixHandle } from "@tellfix/core/bindings";

/** What `provideTellfix()` takes: what `init()` takes, with `identity` and
 *  `fields` able to follow signals. */
export type AngularOptions<Options extends BoundOptions> = DistributiveOmit<Options, "identity" | "fields"> & {
  /** Who is filing; null or undefined for no one. A signal (or a function
   *  that reads one) is followed: a change reaches the next report, and going
   *  from someone to no one (a sign-out) clears it. */
  identity?: Live<Identity | null | undefined>;
  /** Your app's own details for every report. A signal is followed: each
   *  change replaces them. */
  fields?: Live<ReportField[] | undefined>;
};

export interface AngularBindings<Options extends BoundOptions, Mode extends string> {
  TELLFIX: InjectionToken<TellfixControls<Mode>>;
  provideTellfix: (options: AngularOptions<Options> | (() => AngularOptions<Options>)) => EnvironmentProviders;
  injectTellfix: () => TellfixControls<Mode>;
}

/**
 * Angular bindings over the web SDK. `init` puts the widget on the page, and
 * `page` reaches whichever widget it put there last.
 */
export function bindAngular<Options extends BoundOptions, Mode extends string>(
  init: (options: Options) => TellfixHandle<Mode>,
  page: TellfixControls<Mode>,
): AngularBindings<Options, Mode> {
  /** The page's widget. Provided in root, so it can be injected anywhere,
   *  with `provideTellfix()` or without, and replaced in a test. */
  const TELLFIX = new InjectionToken<TellfixControls<Mode>>("Tellfix", { providedIn: "root", factory: () => page });

  /**
   * Put the widget on the page when the app starts, and take it off when the
   * app is destroyed:
   *
   *     bootstrapApplication(App, { providers: [provideTellfix({ projectKey: "pk_..." })] });
   *
   * Given a function, it is called in an injection context, so the options
   * can come from your services:
   *
   *     provideTellfix(() => {
   *       const auth = inject(AuthService);
   *       return { projectKey: "pk_...", identity: auth.user };
   *     });
   *
   * In the browser only: on the server it does nothing.
   */
  function provideTellfix(options: AngularOptions<Options> | (() => AngularOptions<Options>)): EnvironmentProviders {
    return makeEnvironmentProviders([
      provideEnvironmentInitializer(() => {
        if (!isPlatformBrowser(inject(PLATFORM_ID))) return;
        const { identity, fields, ...rest } = typeof options === "function" ? options() : options;
        const initialIdentity = read(identity) ?? undefined;
        const initialFields = read(fields);
        const handle = init({
          ...rest,
          identity: initialIdentity,
          fields: initialFields,
        } as unknown as Options);
        inject(DestroyRef).onDestroy(() => handle.destroy());

        // init() has both values already; the effects pass on what changes
        // after. They run their first time later, so they compare with what
        // init() was given rather than skip that run.
        if (typeof identity === "function") {
          let last = initialIdentity ?? null;
          effect(() => {
            last = syncIdentity(handle, identity(), last);
          });
        }
        if (typeof fields === "function") {
          let last = initialFields;
          effect(() => {
            last = syncFields(handle, fields(), last);
          });
        }
      }),
    ]);
  }

  return { TELLFIX, provideTellfix, injectTellfix: () => inject(TELLFIX) };
}
