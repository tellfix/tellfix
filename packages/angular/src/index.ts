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
import type { Identity, ReportField, SentrySource } from "@tellfix/core";

/** The widget `init()` puts on the page. */
export interface TellfixHandle<Mode extends string = string> {
  open(): void;
  start(mode: Mode): void;
  close(): void;
  identify(identity: Identity | null): void;
  setFields(fields: ReportField[]): void;
  /** Opt this user in (with `optIn`, our button shows) or out. */
  enable(): void;
  disable(): void;
  isEnabled(): boolean;
  setSentry(source: SentrySource): void;
  destroy(): void;
}

/** The page's widget: the handle's calls, less `destroy()`, which belongs to
 *  the app. Until `provideTellfix()` has started it, and on the server, they
 *  do nothing. */
export type TellfixControls<Mode extends string = string> = Omit<TellfixHandle<Mode>, "destroy">;

/** The options this binding reads itself. `init()` takes the rest as they are. */
export interface BoundOptions {
  identity?: Identity;
  fields?: ReportField[];
}

/** Omit for each member of a union, so a union of options (a project key or
 *  a transport) stays one. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A value, or a function that reads signals: the widget follows every change. */
export type Live<T> = T | (() => T);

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

const read = <T>(value: Live<T>): T => (typeof value === "function" ? (value as () => T)() : value);

/** Identity and fields are plain data: a function that builds them afresh on
 *  each call still has the same ones when nothing in them changed. */
const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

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
        const handle = init({
          ...rest,
          identity: read(identity) ?? undefined,
          fields: read(fields),
        } as unknown as Options);
        inject(DestroyRef).onDestroy(() => handle.destroy());

        // init() has both values already; the effects pass on what changes
        // after. They run their first time later, so they compare with what
        // init() was given rather than skip that run.
        if (typeof identity === "function") {
          let last = read(identity) ?? null;
          effect(() => {
            const now = identity() ?? null;
            if (same(now, last)) return;
            if (now) handle.identify(now);
            else if (last) handle.identify(null);
            last = now;
          });
        }
        if (typeof fields === "function") {
          let last = read(fields);
          effect(() => {
            const now = fields();
            if (same(now, last)) return;
            last = now;
            handle.setFields(now ?? []);
          });
        }
      }),
    ]);
  }

  return { TELLFIX, provideTellfix, injectTellfix: () => inject(TELLFIX) };
}
