import type { Position } from "../position.ts";

/** Complete typed message catalog for all user-facing strings in the Tellfix widget. */
export interface WidgetMessages {
  // Shared / Overrides
  panelTitle: string;
  screenshotLabel: string;
  submitLabel: string;
  confirmationMessage: string;
  close: string;
  dismiss: string;
  discard: string;
  keepEditing: string;
  discardDraft: string;
  discardDraftBody: string;

  // Launcher
  launcherLabel: string;
  /** `{corner}` placeholder is replaced with the localized corner label. */
  launcherMoved: string;
  corners: Readonly<Record<Position, string>>;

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
  tryAgain: string;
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
}

/** Replace `{key}` placeholders in a catalog message. */
export function formatMessage(template: string, params: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => String(params[key] ?? ""));
}
