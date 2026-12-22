// @tellfix/web/svelte - Tellfix in Svelte 5 and SvelteKit.
//
// initTellfix({ projectKey: "pk_..." }) once, in your root layout's script:
// the widget is on the page while that layout is mounted. useTellfix() opens
// it from any component. The bindings live in packages/svelte; this entry
// hands them init().

import { bindSvelte, type SvelteOptions, type TellfixControls } from "@tellfix/svelte";
import type { StartMode } from "@tellfix/widget";
import { init, type InitOptions } from "./index.ts";
import { pageControls } from "./on-page.ts";

const svelte = bindSvelte(init, pageControls);

/**
 * Put the widget on the page while the calling component is mounted. Call it
 * in a component's script, once, in the root layout:
 *
 *     initTellfix({ projectKey: "pk_...", identity: () => data.user });
 *
 * `identity` and `fields` take a value or a function that reads your runes:
 * the widget follows every change, and going from a user to none (a
 * sign-out) clears it. The other options are read when the widget starts. It
 * starts on mount, so on the server it does nothing. Returns the same calls
 * as `useTellfix()`.
 */
export const initTellfix: (options: SvelteOptions<InitOptions>) => TellfixControls<StartMode> = svelte.initTellfix;

/** Open or close the page's widget from any component or module, and say
 *  who is signed in: `open()` shows the chooser, `start(mode)` skips it.
 *  Until `initTellfix()`'s component has mounted, the calls do nothing. */
export const useTellfix: () => TellfixControls<StartMode> = svelte.useTellfix;

export type { Live, SvelteOptions, TellfixControls } from "@tellfix/svelte";
export type { InitOptions, TellfixHandle } from "./index.ts";
export {
  TELLFIX_CLOUD_ENDPOINT,
  type CustomDestination,
  type Destination,
  type ProjectDestination,
} from "./destination.ts";
export type {
  CaptureMode,
  Position,
  StartMode,
  TriggerMode,
  WidgetTheme,
} from "@tellfix/widget";
export type {
  BeforeSend,
  Identity,
  PrivacyOptions,
  ProjectKey,
  ReplayBufferOptions,
  ReportField,
  ReportFieldType,
  SubmitResult,
  Transport,
} from "@tellfix/core";
