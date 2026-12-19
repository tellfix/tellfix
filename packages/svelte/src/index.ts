// @tellfix/svelte - Svelte 5 bindings for the web SDK's init(): initTellfix()
// in a component's script puts the widget on the page while that component
// is mounted, and useTellfix() reaches it from anywhere.
//
// Plain TypeScript, no .svelte files, so it needs no Svelte compiler to
// build. It takes init() as an argument rather than importing @tellfix/web,
// which bundles this package as its /svelte entry: the dependency runs one
// way only. Hosts import it from there (`@tellfix/web/svelte`).

import { onMount } from "svelte";
import { toStore } from "svelte/store";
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

/** The page's widget, from any component: the handle's calls, less
 *  `destroy()`, which belongs to the component that called `initTellfix()`.
 *  Until it has mounted, and on the server, they do nothing. */
export type TellfixControls<Mode extends string = string> = Omit<TellfixHandle<Mode>, "destroy">;

/** The options this binding reads itself. `init()` takes the rest as they are. */
export interface BoundOptions {
  identity?: Identity;
  fields?: ReportField[];
}

/** Omit for each member of a union, so a union of options (a project key or
 *  a transport) stays one. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A value, or a function that reads it from runes (`$state`, `$props`,
 *  `$derived`): the widget follows every change. */
export type Live<T> = T | (() => T);

/** What `initTellfix()` takes: what `init()` takes, with `identity` and
 *  `fields` able to follow your state. */
export type SvelteOptions<Options extends BoundOptions> = DistributiveOmit<Options, "identity" | "fields"> & {
  /** Who is filing; null or undefined for no one. As a function, a change
   *  reaches the next report, and going from someone to no one (a sign-out)
   *  clears it. */
  identity?: Live<Identity | null | undefined>;
  /** Your app's own details for every report. As a function, each change
   *  replaces them. */
  fields?: Live<ReportField[] | undefined>;
};

export interface SvelteBindings<Options extends BoundOptions, Mode extends string> {
  initTellfix: (options: SvelteOptions<Options>) => TellfixControls<Mode>;
  useTellfix: () => TellfixControls<Mode>;
}

const read = <T>(value: Live<T>): T => (typeof value === "function" ? (value as () => T)() : value);

/** Identity and fields are plain data: a function that builds them afresh on
 *  each call still has the same ones when nothing in them changed. */
const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * Svelte bindings over the web SDK. `init` puts the widget on the page, and
 * `page` reaches whichever widget it put there last.
 */
export function bindSvelte<Options extends BoundOptions, Mode extends string>(
  init: (options: Options) => TellfixHandle<Mode>,
  page: TellfixControls<Mode>,
): SvelteBindings<Options, Mode> {
  /**
   * Put the widget on the page while the calling component is mounted. Call
   * it once, in the script of your root layout (`+layout.svelte`) or `App`:
   *
   *     initTellfix({ projectKey: "pk_...", identity: () => data.user });
   *
   * In the browser, on mount. On the server it does nothing, so a SvelteKit
   * page renders as it would without it.
   */
  function initTellfix({ identity, fields, ...rest }: SvelteOptions<Options>): TellfixControls<Mode> {
    onMount(() => {
      const first = read(identity) ?? undefined;
      const initialFields = read(fields);
      const handle = init({ ...rest, identity: first, fields: initialFields } as unknown as Options);
      const stops: (() => void)[] = [];

      // toStore() runs the getter in an effect of Svelte's own, so a rune it
      // reads makes it run again. The store hands over the current value at
      // once, which init() already has.
      if (typeof identity === "function") {
        let last = first ?? null;
        stops.push(
          toStore(identity).subscribe((now = null) => {
            if (same(now, last)) return;
            if (now) handle.identify(now);
            else if (last) handle.identify(null);
            last = now;
          }),
        );
      }
      if (typeof fields === "function") {
        let last = initialFields;
        stops.push(
          toStore(fields).subscribe((now) => {
            if (same(now, last)) return;
            last = now;
            handle.setFields(now ?? []);
          }),
        );
      }

      return () => {
        for (const stop of stops) stop();
        handle.destroy();
      };
    });
    return page;
  }

  return { initTellfix, useTellfix: () => page };
}
