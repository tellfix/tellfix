// @tellfix/web/vue - Tellfix in Vue and Nuxt.
//
// <Tellfix project-key="pk_..." /> once, in your root component: the widget
// is on the page while it is mounted. useTellfix() opens it from any
// component. The bindings live in packages/vue; this entry hands them init().

import { bindVue, type TellfixComponent, type TellfixControls } from "@tellfix/vue";
import type { StartMode } from "@tellfix/widget";
import { init, type InitOptions } from "./index.ts";
import { pageControls } from "./on-page.ts";

/** How `<Tellfix>` reads each of `init()`'s options: one that takes `true`
 *  is a flag, so a bare attribute (`<Tellfix opt-in />`) turns it on. */
type Kinds = { [K in keyof InitOptions]-?: true extends InitOptions[K] ? "flag" : "value" };

/** Every option `init()` takes, each a prop of `<Tellfix>`. A new option
 *  that is missing here, or a flag written as a value, fails the typecheck. */
const OPTIONS: Kinds = {
  projectKey: "value",
  endpoint: "value",
  transport: "value",
  identity: "value",
  fields: "value",
  trigger: "value",
  position: "value",
  theme: "value",
  locale: "value",
  featureRequests: "flag",
  components: "value",
  privacy: "value",
  consoleErrors: "flag",
  trail: "flag",
  slowInteractions: "flag",
  recording: "value",
  replayBuffer: "flag",
  screenshot: "value",
  loader: "value",
  beforeSend: "value",
  onSubmitted: "value",
  caption: "value",
  emailCapture: "value",
  nameCapture: "flag",
  commentsForAgent: "flag",
  draggable: "flag",
  shortcuts: "flag",
  optIn: "flag",
  optInLink: "flag",
  sentry: "flag",
  sentryFeedback: "flag",
};

const vue = bindVue(init, pageControls, OPTIONS);

/**
 * The widget, for as long as this component is mounted. Its props are
 * `init()`'s options:
 *
 *     <Tellfix project-key="pk_..." :identity="user" />
 *
 * It renders nothing, and puts the widget on the page once mounted, so a
 * server render (Nuxt) has nothing to do. `identity` and `fields` follow
 * your props: a change reaches the next report, and dropping `identity` (a
 * sign-out) clears it, and a new `sentry` reaches the live widget. A new
 * `project-key`, `endpoint` or `transport` starts a new widget, so keep a
 * `transport` of your own in a const; the other props are read when it
 * starts.
 */
export const Tellfix: TellfixComponent<InitOptions> = vue.Tellfix;

/** Open or close the page's widget from any component, and say who is
 *  signed in: `open()` shows the chooser, `start(mode)` skips it. Until a
 *  `<Tellfix>` has mounted, the calls do nothing. */
export const useTellfix: () => TellfixControls<StartMode> = vue.useTellfix;

export type { TellfixComponent, TellfixControls } from "@tellfix/vue";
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
