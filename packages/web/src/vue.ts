// @tellfix/web/vue - Tellfix in Vue and Nuxt.
//
// <Tellfix project-key="pk_..." /> once, in your root component: the widget
// is on the page while it is mounted. useTellfix() opens it from any
// component. The bindings live in packages/vue; this entry hands them init().

import { bindVue, type TellfixComponent, type TellfixControls } from "@tellfix/vue";
import type { StartMode } from "@tellfix/widget";
import { init, type InitOptions } from "./index.ts";
import { pageControls } from "./on-page.ts";

/** Every option `init()` takes, each a prop of `<Tellfix>`. A new option
 *  that is missing here fails the typecheck. */
const OPTIONS: Record<keyof InitOptions, true> = {
  projectKey: true,
  endpoint: true,
  transport: true,
  identity: true,
  fields: true,
  trigger: true,
  position: true,
  theme: true,
  featureRequests: true,
  components: true,
  privacy: true,
  consoleErrors: true,
  trail: true,
  recording: true,
  screenshot: true,
  loader: true,
  beforeSend: true,
  onSubmitted: true,
  caption: true,
  commentsForAgent: true,
  draggable: true,
  optIn: true,
  optInLink: true,
  sentry: true,
  sentryFeedback: true,
};

const vue = bindVue(init, pageControls, Object.keys(OPTIONS) as (keyof InitOptions)[]);

/**
 * The widget, for as long as this component is mounted. Its props are
 * `init()`'s options:
 *
 *     <Tellfix project-key="pk_..." :identity="user" />
 *
 * It renders nothing, and puts the widget on the page once mounted, so a
 * server render (Nuxt) has nothing to do. `identity` and `fields` follow
 * your props: a change reaches the next report, and dropping `identity` (a
 * sign-out) clears it. A new `project-key`, `endpoint` or `transport`
 * starts a new widget; the other props are read when it starts.
 */
export const Tellfix: TellfixComponent<InitOptions> = vue.Tellfix;

/** Open or close the page's widget from any component, and say who is
 *  signed in: `open()` shows the chooser, `start(mode)` skips it. Until a
 *  `<Tellfix>` has mounted, the calls do nothing. */
export const useTellfix: () => TellfixControls<StartMode> = vue.useTellfix;

export type { TellfixComponent, TellfixControls } from "@tellfix/vue";
export type { InitOptions, TellfixHandle } from "./index.ts";
export { TELLFIX_CLOUD_ENDPOINT, type CustomDestination, type Destination, type ProjectDestination } from "./destination.ts";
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
  ReportField,
  ReportFieldType,
  SubmitResult,
  Transport,
} from "@tellfix/core";
