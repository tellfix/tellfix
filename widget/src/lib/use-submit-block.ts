import { useId, useState } from "react";
import type { SubmitBlocker } from "./submit-validation.ts";

/** What the last press of Send was refused for, besides the email, which its
 *  own field shows. */
type Held = Exclude<SubmitBlocker, "email">;

export interface SubmitBlock {
  on: Held | null;
  set: (on: Held | null) => void;
  /** The id of the message that says so. */
  id: string;
  /** For the text box: ties it to the message while it is what's missing. */
  field: { "aria-invalid"?: true; "aria-describedby"?: string };
}

/** Held until it is dealt with, and then forgotten: a later recording, or a
 *  box emptied again, starts without the old message. */
export function useSubmitBlock(voiceBusy: boolean, hasContent: boolean): SubmitBlock {
  const id = useId();
  const [held, setHeld] = useState<Held | null>(null);
  const settled = held === "voice" ? !voiceBusy : held === "content" && (hasContent || voiceBusy);
  if (settled) setHeld(null);
  const on = settled ? null : held;
  return {
    on,
    set: setHeld,
    id,
    field: on === "content" ? { "aria-invalid": true, "aria-describedby": id } : {},
  };
}
