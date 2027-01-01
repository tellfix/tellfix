import type { ShortcutMode } from "@tellfix/core";
import type { LauncherMessages } from "./launcher-messages.ts";

/** Complete typed message catalog for all user-facing strings in the Tellfix widget. */
export interface WidgetMessages extends LauncherMessages {
  // Shared / Overrides
  panelTitle: string;
  screenshotLabel: string;
  submitLabel: string;
  confirmationMessage: string;
  close: string;
  discard: string;
  keepEditing: string;
  discardDraft: string;
  discardDraftBody: string;

  // Chooser
  screenshotDescription: string;
  fullPageLabel: string;
  recordLabel: string;
  recordDescription: string;
  /** `{seconds}` placeholder is replaced with the replay window duration. */
  attachReplayLabel: string;
  attachReplayDescription: string;
  commentLabel: string;
  commentDescription: string;
  featureLabel: string;
  featureDescription: string;
  moveButtonLabel: string;
  poweredBy: string;

  // Bug Composer
  grabbingScreenshot: string;
  grabbingScreenshotAnnounce: string;
  captureFailedBug: string;
  recordingPreviewAlt: string;
  replayPreviewAlt: string;
  capturedScreenshotAlt: string;
  editMarkup: string;
  additionalDetailsLabel: string;
  describeIssueLabel: string;
  anythingToAddPlaceholder: string;
  describeIssuePlaceholder: string;
  bugContentRequired: string;
  preferToType: string;
  sessionRecorded: string;
  sessionRecordedWithVoice: string;
  replayAttached: string;
  voicePrompt: string;
  voiceBusyError: string;

  // Feature Composer
  featureTitle: string;
  featureSubmitLabel: string;
  featurePlaceholder: string;
  featureAriaLabel: string;
  featureVoicePrompt: string;
  featureContentRequired: string;
  importancePrompt: string;
  importanceGroupLabel: string;
  importanceNice: string;
  importanceImportant: string;
  importanceCritical: string;
  captureFailedFeature: string;
  attachedScreenshotAlt: string;
  screenshotAttached: string;
  removeScreenshot: string;
  addScreenshot: string;

  // Markup Toolbar
  cancelEsc: string;
  toolSelect: string;
  toolBox: string;
  toolArrow: string;
  toolDraw: string;
  toolText: string;
  toolBlur: string;
  toolCrop: string;
  /** `{color}` placeholder is replaced with the color name. */
  colorLabel: string;
  undo: string;
  redo: string;
  delete: string;
  keyboardShortcuts: string;
  /** `{mode}` placeholder is replaced with the shortcut mode label. */
  shortcutsLabel: string;
  next: string;

  // Result
  sending: string;
  finishingRecording: string;
  attachingReplay: string;
  featureConfirmationMessage: string;
  copyLink: string;
  copied: string;
  openReport: string;
  linkCopiedAnnouncement: string;
  copyLinkFailed: string;
  somethingWentWrong: string;
  recordingFailed: string;
  couldntStartRecording: string;
  couldntAttachReplay: string;
  uploadFailed: string;

  // Email & Name fields
  emailRequiredError: string;
  emailInvalidError: string;
  emailRequiredLabel: string;
  emailOptionalLabel: string;
  emailPlaceholder: string;
  nameOptionalLabel: string;
  namePlaceholder: string;

  // The project's own form fields
  /** `{label}` is the field's own label, in the project's words. */
  fieldRequiredError: string;
  fieldSelectPlaceholder: string;

  // Fixed notice
  fixedSingleTitle: string;
  /** `{count}` placeholder is replaced with the number of fixed reports. */
  fixedMultipleTitle: string;
  fixedDefaultBody: string;

  // Dialog aria-labels
  dialogMarkup: string;
  dialogFinishingRecording: string;
  dialogAttachingReplay: string;
  dialogSendingIdea: string;
  dialogSendingFeedback: string;
  dialogIdeaSent: string;
  dialogFeedbackSent: string;
  dialogError: string;
  dialogFeedback: string;

  // Colours of the markup palette, by hex value, and the shortcut modes
  colors: Readonly<Record<string, string>>;
  shortcutModes: Readonly<Record<ShortcutMode, string>>;

  // Voice note
  voiceWaiting: string;
  voiceWaitingCancel: string;
  voiceRecord: string;
  voiceStop: string;
  voicePlay: string;
  voicePause: string;
  voiceDelete: string;
  voiceStarted: string;
  voiceStopped: string;
  voiceStoppedAtLimit: string;
  voiceNoAudio: string;
  voiceFailed: string;
  voiceMicBlocked: string;
  voicePlaybackUnavailable: string;

  // Comment mode
  commentPrompt: string;
  commentKeysHint: string;
  commentDraftKept: string;
  commentPickSomething: string;
  commentPickNext: string;
  commentOrDone: string;
  commentSent: string;
  commentSentOne: string;
  commentSentMany: string;
  commentDone: string;
  commentDoneLabel: string;
  commentStop: string;
  commentDiscardDraft: string;
  commentKeepDraft: string;
  commentTitle: string;
  /** `{name}` is the words of what was picked. */
  commentOn: string;
  commentPickElse: string;
  commentDropVoice: string;
  keep: string;
  drop: string;
  commentQuotedText: string;
  commentAriaLabel: string;
  commentPlaceholder: string;
  commentVoicePrompt: string;
  commentContentRequired: string;
  commentSubmit: string;
  commentNumber: string;
  commentClose: string;
  commentText: string;
  commentSentStatus: string;
  commentRemovePin: string;

  // Recording bar
  recording: string;
  recordingPaused: string;
  recordingStarted: string;
  recordingEndingSoon: string;
  recordingEndingSoonStatus: string;
  recordingVoiceOn: string;
  recordingVoiceOff: string;
  recordingVoiceOnHint: string;
  recordingVoiceOffHint: string;
  recordingNoMic: string;
  recordingUsePage: string;
  recordingUndoMark: string;
  recordingClearMarks: string;
  recordingRemoveMark: string;
  recordingPause: string;
  recordingResume: string;
  recordingPauseLabel: string;
  recordingResumeLabel: string;
  recordingDiscardLabel: string;
  recordingDiscardConfirm: string;
  recordingStop: string;

  // Markup canvas
  markupHint: string;
  markupFreezing: string;
  markupCaptureFailed: string;
  markupRetryCapture: string;
  markupContinueWithout: string;
  markupDiscardMarks: string;
  markupDiscardChanges: string;
  markupCropTopLeft: string;
  markupCropTopRight: string;
  markupCropBottomLeft: string;
  markupCropBottomRight: string;
  noteLabel: string;
  notePlaceholder: string;

  // Drawing, as read to screen readers
  canvasMarkup: string;
  canvasRecording: string;
  canvasTool: string;
  canvasCornersHint: string;
  canvasEndpointsHint: string;
  canvasTextHint: string;
  canvasCropHint: string;
  canvasSelectHint: string;
  arrowStartSet: string;
  shapeStartSet: string;
  cropStartSet: string;
  cropResizeSet: string;
  placementCancelled: string;
  textInputOpened: string;
  cropUpdated: string;
  cropCleared: string;
  cropUndone: string;
  cropRedone: string;
  markUndone: string;
  markRedone: string;
  marksCleared: string;
  marksGroup: string;
  markBox: string;
  markArrow: string;
  markDrawing: string;
  markBlur: string;
  markText: string;
  markCreated: string;
  markAdded: string;
  markDeleted: string;
  markDeletedAny: string;
  markSelected: string;
  markDeselected: string;

  // File attachments
  attachFiles: string;
  /** `{max}` placeholder is replaced with the max number of files. */
  attachFilesHint: string;
  attachedFilesLabel: string;
  /** `{name}` placeholder is replaced with the file name. */
  removeAttachment: string;
  /** `{name}` placeholder is replaced with the file name. */
  attachmentUnsupportedType: string;
  /** `{name}` placeholder is replaced with the file name. */
  attachmentFileTooLarge: string;
  /** `{max}` placeholder is replaced with the max number of files. */
  attachmentTooManyFiles: string;
  attachmentTotalTooLarge: string;
}

/** Replace `{key}` placeholders in a catalog message. */
export function formatMessage(template: string, params: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => String(params[key] ?? ""));
}
