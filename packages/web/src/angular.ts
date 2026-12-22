// @tellfix/web/angular - Tellfix in Angular.
//
// provideTellfix({ projectKey: "pk_..." }) in your app's providers: the
// widget is on the page for the life of the app. injectTellfix() opens it
// from any component or service. The bindings live in packages/angular; this
// entry hands them init().

import type { EnvironmentProviders, InjectionToken } from "@angular/core";
import { bindAngular, type AngularOptions, type TellfixControls } from "@tellfix/angular";
import type { StartMode } from "@tellfix/widget";
import { init, type InitOptions } from "./index.ts";
import { pageControls } from "./on-page.ts";

const angular = bindAngular(init, pageControls);

/** The page's widget, as a token: `inject(TELLFIX)` is `injectTellfix()`.
 *  Provided in root; a test can provide a stand-in. */
export const TELLFIX: InjectionToken<TellfixControls<StartMode>> = angular.TELLFIX;

/**
 * Put the widget on the page when the app starts, and take it off when the
 * app is destroyed:
 *
 *     bootstrapApplication(App, { providers: [provideTellfix({ projectKey: "pk_..." })] });
 *
 * Pass a function to read your services: it runs in an injection context.
 * `identity` and `fields` take a value or a signal (or a function that
 * reads signals): the widget follows every change, and going from a user to
 * none (a sign-out) clears it. The other options are read once. In the
 * browser only: under server rendering it does nothing.
 */
export const provideTellfix: (
  options: AngularOptions<InitOptions> | (() => AngularOptions<InitOptions>),
) => EnvironmentProviders = angular.provideTellfix;

/** Open or close the page's widget from any component or service, and say
 *  who is signed in: `open()` shows the chooser, `start(mode)` skips it.
 *  Call it in an injection context (a field initializer or constructor).
 *  Until `provideTellfix()` has started the widget, the calls do nothing. */
export const injectTellfix: () => TellfixControls<StartMode> = angular.injectTellfix;

export type { AngularOptions, Live, TellfixControls } from "@tellfix/angular";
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
