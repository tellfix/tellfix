// @tellfix/core/bindings - shared handle contracts and reactive sync helpers
// for framework adapter packages (@tellfix/angular, @tellfix/svelte,
// @tellfix/vue) and @tellfix/widget.
//
// Kept on a dedicated subpath so `@tellfix/core` (and `@tellfix/web/core`)
// stays focused on the capture engine.

import type { Identity, ReportField } from "@tellfix/shared";
import type { SentrySource } from "./sentry.ts";

/** The widget `init()` or `mount()` puts on the page. */
export interface TellfixHandle<Mode extends string = string> {
  /** Show the chooser. */
  open(): void;
  /** Go straight into a screenshot, a recording or a feature request,
   *  skipping the chooser. */
  start(mode: Mode): void;
  close(): void;
  /** Who files from now on. `null` forgets them, for a sign-out, so later
   *  reports carry no identity. */
  identify(identity: Identity | null): void;
  /** Replaces your app's details sent with every report. */
  setFields(fields: ReportField[]): void;
  /** Opt this user in: with `optIn`, our launcher shows. Remembered on this
   *  site. */
  enable(): void;
  /** Opt this user out: with `optIn`, our launcher hides and an open widget
   *  closes. Remembered on this site. */
  disable(): void;
  /** Whether this user has opted in, for your own "Help improve this app"
   *  toggle. `tellfix:enabled-change` on `window` says when it changes. */
  isEnabled(): boolean;
  /** Where bug reports' Sentry ids come from: your Sentry namespace, ids
   *  passed by hand (`{ eventId, replayId, traceId, dsn }`), `true` for
   *  `window.Sentry` (the default), or `false` for none. */
  setSentry(source: SentrySource): void;
  /** Unmount the UI, remove it from the page and destroy the instance. */
  destroy(): void;
}

/** The page's widget: the handle's calls, less `destroy()`, which belongs to
 *  the host binding. Until the widget has mounted, and on the server, they do
 *  nothing. */
export type TellfixControls<Mode extends string = string> = Omit<TellfixHandle<Mode>, "destroy">;

/** The options a framework binding reads itself. `init()` takes the rest as they are. */
export interface BoundOptions {
  identity?: Identity;
  fields?: ReportField[];
}

/** Omit for each member of a union, so a union of options (a project key or
 *  a transport) stays one. */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A value, or a function that reads reactive state: the widget follows every change. */
export type Live<T> = T | (() => T);

/** Reads a static value or calls a reactive getter. */
export const read = <T>(value: Live<T>): T => (typeof value === "function" ? (value as () => T)() : value);

/** Identity and fields are plain data: a getter or template that builds them
 *  afresh still has the same ones when nothing in them changed. */
export const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Syncs a reactive `identity` update onto a handle: identifies on change,
 *  clears with `null` when transitioning from a user to no one (sign-out),
 *  and does nothing when unchanged or when already absent. Returns the
 *  normalized value to keep as the next `prev`. */
export function syncIdentity(
  handle: Pick<TellfixHandle, "identify">,
  next: Identity | null | undefined,
  prev: Identity | null | undefined,
): Identity | null {
  const now = next ?? null;
  const before = prev ?? null;
  if (same(now, before)) return before;
  if (now) handle.identify(now);
  else if (before) handle.identify(null);
  return now;
}

/** Syncs a reactive `fields` update onto a handle: replaces fields on change
 *  (passing `[]` when cleared to `undefined`), and does nothing when
 *  unchanged. Returns `next` to keep as the next `prev`. */
export function syncFields(
  handle: Pick<TellfixHandle, "setFields">,
  next: ReportField[] | undefined,
  prev: ReportField[] | undefined,
): ReportField[] | undefined {
  if (same(next, prev)) return prev;
  handle.setFields(next ?? []);
  return next;
}
