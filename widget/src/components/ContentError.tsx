import type { SubmitBlock } from "../lib/use-submit-block.ts";

/** Why there is nothing to send, right under the text box it is about. */
export function ContentError({ block, message }: { block: SubmitBlock; message: string }) {
  if (block.on !== "content") return null;
  return (
    <p id={block.id} role="alert" aria-live="assertive" className="mt-1 text-xs text-error">
      {message}
    </p>
  );
}
