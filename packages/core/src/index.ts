// @tellfix/core - the capture engine, with no UI and no React.
//
// Importing this module does nothing: only a call has effects, and rrweb and
// modern-screenshot load on the first capture, not with this file.
//
// `createTellfix()` is the assembled pipeline; `destroy()` undoes everything
// it sets up. The building blocks below it are exported too, for a host that
// assembles its own.

export { createTellfix, type Tellfix, type TellfixOptions } from "./tellfix.ts";
export type {
  BeforeSend,
  CaptureScreenshotOptions,
  Draft,
  DraftOptions,
  DraftState,
  Recording,
  SubmitInput,
} from "./draft.ts";
export type { PrivacyOptions } from "./privacy.ts";
export {
  RateLimitedError,
  SHOW_WIDGET,
  tellfixTransport,
  type Report,
  type SubmitResult,
  type Transport,
} from "./transport.ts";
export { REVIEW_LINK_PARAM } from "./review.ts";
export type { FixedReports } from "./fixed.ts";
export { createAnnotations, type Annotations } from "./annotate.ts";
export {
  canSessionRecord,
  startSessionRecording,
  type RecordingOptions,
  type RrwebRecordOptions,
  type SessionCapture,
  type SessionRecording,
  type SessionRecordingOptions,
} from "./session.ts";
export {
  DEFAULT_REPLAY_WINDOW_MS,
  MAX_REPLAY_WINDOW_MS,
  startReplayBuffer,
  type ReplayBuffer,
  type ReplayBufferOptions,
  type StartReplayBufferOptions,
} from "./replay-buffer.ts";
export {
  bakeMarks,
  captureFullPage,
  captureViewport,
  fullPageScale,
  MAX_CANVAS_PIXELS,
  MAX_FULL_PAGE_HEIGHT,
  MAX_FULL_PAGE_TILES,
  type BakeOptions,
  type CaptureFullPageOptions,
  type Landmark,
  type CaptureViewportOptions,
  type ScreenshotOptions,
  type ScreenshotSource,
  type ScreenshotSourceContext,
} from "./capture.ts";
export {
  captureErrors,
  captureMetadata,
  captureSlowInteractions,
  type ErrorLog,
  type MetadataInput,
  type SlowInteractionLog,
} from "./metadata.ts";
export { EARLY_SNIPPET, EARLY_SNIPPET_HASH } from "./early.ts";
export { isSecretHeader, redactBody, redactHeaders, redactUrl } from "./redact.ts";
export {
  captureTrail,
  type PayloadCaptureMode,
  type Trail,
  type TrailOptions,
  type TrailSnapshot,
} from "./trail.ts";
export { componentPath, cssPath, elementAt } from "./selector.ts";
export { elementName, pointAt, textHidden, QUOTE_MAX, type CommentTarget, type Pointed } from "./comment.ts";
export {
  parseDsn,
  readSentry,
  sentryId,
  type SentryFeedback,
  type SentryIds,
  type SentrySdk,
  type SentrySource,
} from "./sentry.ts";
export { defaultCaptureLoader, preloadCapture, type CaptureLoader } from "./loader.ts";
export { startAudioRecording, type AudioRecorder } from "./audio.ts";
export {
  OPT_IN_CHANGE_EVENT,
  OPT_IN_PARAM,
  optInChoice,
  takeOptInLink,
  type OptInChoice,
} from "./opt-in.ts";
export {
  SHORTCUT_MODE_KEY,
  SHORTCUT_MODE_LABELS,
  SHORTCUT_MODES,
  captureShortcut,
  formatAriaKeyShortcuts,
  formatShortcutHint,
  isShortcutMode,
  isTyping,
  loadShortcutMode,
  saveShortcutMode,
  shortcutEventKey,
  shortcutModeKey,
  shortcutModePreference,
  type CaptureShortcut,
  type ShortcutModePreference,
} from "./shortcuts.ts";
export {
  DESKTOP_MIN_WIDTH,
  MAX_TARGETING_EXCLUDE_PATHS,
  MAX_TARGETING_FIELD_LENGTH,
  MAX_TARGETING_INCLUDE_PATHS,
  MAX_TARGETING_PATH_LENGTH,
  MAX_TARGETING_SEGMENTS,
  MAX_TARGETING_VALUE_LENGTH,
  TABLET_MIN_WIDTH,
  WIDGET_TARGETING_DEVICES,
  WIDGET_TARGETING_OPERATORS,
  detectDeviceType,
  evaluateWidgetTargeting,
  matchPathPattern,
  matchesSegmentRule,
  normalizePathname,
  normalizeWidgetTargeting,
  parseWidgetTargeting,
  validateTargetingPathPattern,
  type PathPatternValidation,
  type TargetingContext,
  type TargetingEvaluation,
  type TargetingEvaluationReason,
} from "./targeting.ts";
export * from "./marks.ts";
export type {
  CapturedMetadata,
  Identity,
  Importance,
  IssueKind,
  PageComment,
  ProjectKey,
  Region,
  ReportField,
  ReportFieldType,
  SentryContext,
  ShortcutMode,
  WidgetAccess,
  WidgetTargeting,
  WidgetTargetingDevice,
  WidgetTargetingSegmentOperator,
  WidgetTargetingSegmentRule,
} from "@tellfix/shared";
