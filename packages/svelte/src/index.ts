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
          toStore(identity).subscribe((now) => {
            last = syncIdentity(handle, now, last);
          }),
        );
      }
      if (typeof fields === "function") {
        let last = initialFields;
        stops.push(
          toStore(fields).subscribe((now) => {
            last = syncFields(handle, now, last);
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
