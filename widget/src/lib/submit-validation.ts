import type { EmailCaptureMode } from "@tellfix/shared";
import { isEmailReady } from "./email.ts";

/** Why a composer submit attempt was blocked, checked in priority order. */
export type SubmitBlocker = "voice" | "content" | "email";

export interface SubmitValidationInput {
  voiceBusy: boolean;
  hasContent: boolean;
  emailMode: EmailCaptureMode;
  email: string;
}

/** Shared copy when a visitor clicks Send while a voice note is still recording. */
export const VOICE_BUSY_ERROR = "Stop recording before sending.";

/** Returns the highest-priority blocker preventing submission, or null when ready. */
export function getSubmitBlocker({
  voiceBusy,
  hasContent,
  emailMode,
  email,
}: SubmitValidationInput): SubmitBlocker | null {
  if (voiceBusy) return "voice";
  if (!hasContent) return "content";
  if (!isEmailReady(emailMode, email)) return "email";
  return null;
}
