import { useCallback, useState } from "react";

/**
 * The text for a polite `role="status"` region, and the setter that says
 * something in it. A screen reader only speaks a live region when its text
 * changes, so saying the same thing twice ("Mark deleted.", then another
 * "Mark deleted.") alternates a trailing no-break space: the text changes,
 * the words don't.
 */
export function useStatus(): [string, (message: string) => void] {
  const [state, setState] = useState({ text: "", n: 0 });
  const say = useCallback((text: string) => setState((s) => ({ text, n: s.n + 1 })), []);
  return [state.n % 2 === 0 ? state.text : `${state.text}\u00a0`, say];
}
