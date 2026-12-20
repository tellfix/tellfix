// @tellfix/vue - Vue bindings for the web SDK's init(): a <Tellfix> component
// that puts the widget on the page for as long as it is mounted, and
// useTellfix() for the page's widget from anywhere.
//
// It takes init() as an argument rather than importing @tellfix/web, which
// bundles this package as its /vue entry: the dependency runs one way only.
// Hosts import it from there (`@tellfix/web/vue`).

import { defineComponent, onBeforeUnmount, onMounted, watch, type DefineComponent, type PropType } from "vue";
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

/** The page's widget, from any component: the handle's calls, less `destroy()`,
 *  which belongs to `<Tellfix>`. Until a `<Tellfix>` has mounted, and on the
 *  server, they do nothing. */
export type TellfixControls<Mode extends string = string> = Omit<TellfixHandle<Mode>, "destroy">;

/** The options this binding reads itself. `init()` takes the rest as they are. */
export interface BoundOptions {
  projectKey?: string;
  endpoint?: string;
  transport?: unknown;
  identity?: Identity;
  fields?: ReportField[];
  sentry?: SentrySource;
}

/** How a prop is read: a `"flag"` takes a boolean, so a bare attribute
 *  (`<Tellfix opt-in />`, which Vue passes as `""`) means true, as it does
 *  for any Vue boolean prop. */
export type PropKind = "flag" | "value";

/** Identity and fields are plain data: a template that writes them as an
 *  object literal makes new ones on every render, with nothing changed. */
const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** `<Tellfix>`: every option `init()` takes, as a prop. */
export type TellfixComponent<Options> = DefineComponent<Options>;

export interface VueBindings<Options, Mode extends string> {
  Tellfix: TellfixComponent<Options>;
  useTellfix: () => TellfixControls<Mode>;
}

/**
 * Vue bindings over the web SDK.
 *
 * `init` puts the widget on the page; `page` reaches whichever widget it put
 * there last; `kinds` names the options `init` takes, which become the
 * component's props, each with how it is read.
 */
export function bindVue<Options extends BoundOptions, Mode extends string>(
  init: (options: Options) => TellfixHandle<Mode>,
  page: TellfixControls<Mode>,
  kinds: Readonly<Record<keyof Options & string, PropKind>>,
): VueBindings<Options, Mode> {
  const names = Object.keys(kinds) as (keyof Options & string)[];
  // A bare attribute is "", which init() would read as false.
  const read = (name: keyof Options & string, value: unknown) =>
    kinds[name] === "flag" && value === "" ? true : value;
  // `type: null` takes any value: init() checks them. The default keeps an
  // absent boolean prop undefined, so init() applies its own default.
  const props = Object.fromEntries(
    names.map((name) => [name, { type: null as unknown as PropType<unknown>, default: undefined }]),
  );

  const Tellfix = defineComponent({
    name: "Tellfix",
    props,
    setup(rawProps) {
      const props = rawProps as Record<string, unknown> & BoundOptions;
      let handle: TellfixHandle<Mode> | null = null;

      // Every prop that is set, read now: init() takes a snapshot.
      const options = () =>
        Object.fromEntries(
          names.flatMap((name) => (props[name] === undefined ? [] : [[name, read(name, props[name])]])),
        ) as unknown as Options;
      const start = () => {
        handle = init(options());
      };
      const stop = () => {
        handle?.destroy();
        handle = null;
      };

      // Mounted, not set up: setup also runs on the server, where there is no
      // page to put a widget on.
      onMounted(start);
      onBeforeUnmount(stop);

      // A new destination is a new widget. A transport of your own counts by
      // identity, so keep it in a const rather than write an object literal
      // in the template, which is a new one on every render.
      watch(
        () => [props.projectKey, props.endpoint, props.transport],
        () => {
          if (!handle) return;
          stop();
          start();
        },
      );
      // Dropping `identity` after it was set (a sign-out) clears it, so the
      // next user's reports never carry the previous account's name. A
      // component never given one leaves alone an identity set with
      // `useTellfix().identify()`.
      watch(
        () => props.identity,
        (now, before) => {
          if (!handle || same(now, before)) return;
          if (now) handle.identify(now);
          else if (before) handle.identify(null);
        },
      );
      // The prop owns the fields: dropping it clears them.
      watch(
        () => props.fields,
        (now, before) => {
          if (!same(now, before)) handle?.setFields(now ?? []);
        },
      );

      // As React's provider does: a Sentry namespace that arrives later (a
      // lazy import) reaches the live widget.
      watch(
        () => props.sentry,
        (now) => handle?.setSentry(now ?? true),
      );

      return () => null;
    },
  });

  return {
    Tellfix: Tellfix as unknown as TellfixComponent<Options>,
    useTellfix: () => page,
  };
}
