import type { EmailCaptureMode } from "@tellfix/shared";
import { isEmailReady } from "./email.ts";

/** Why a composer submit attempt was blocked, checked in priority order. */
export type SubmitBlocker = "voice" | "content" | "email";

interface SubmitValidationInput {
  voiceBusy: boolean;
  hasContent: boolean;
  emailMode: EmailCaptureMode;
  email: string;
}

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
