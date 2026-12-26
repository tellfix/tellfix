import type { IssueKind, Recording } from "@tellfix/core";

/** Where the widget is in a report, and what that step needs. The report
 *  itself (screenshot, bake, session, what gets sent) lives in the core
 *  `Draft`; this is only the UI's position in the flow. */
type Step =
  | { name: "idle" }
  | { name: "choosing" }
  | { name: "marking"; fromComposing?: boolean; reEdit?: boolean }
  | { name: "recording"; recording: Recording }
  /** Stop was pressed: the recorder is handing over the session and the
   *  last frame, which can take seconds on a big page. */
  | { name: "stopping" }
  /** Retroactive replay was chosen: snapshotting the rolling buffer and
   *  taking a last-frame thumbnail. */
  | { name: "attaching" }
  | { name: "composing" }
  /** Comment mode: picking something on the live page, then writing about
   *  it in a popover anchored to it. The popover is this report's form. */
  | { name: "commenting" }
  | { name: "requesting" }
  | { name: "submitting" }
  | { name: "done"; issueId: string; url?: string }
  /** `retry`: the form can be brought back as it was (a failed send). A
   *  recording that failed has nothing to go back to. */
  | { name: "error"; message: string; retry: boolean };

/** Where the UI is in the flow, without the data a step carries. */
export type StepName = Step["name"];

export interface Flow {
  step: Step;
  /** Which form the report goes through: a feature request has its own, and
   *  its screenshot is a detour that comes back to it. */
  kind: IssueKind;
  /** The report is a comment on the live page, written in its popover. */
  comment?: boolean;
  /** Comments sent since comment mode began. Each one is its own report,
   *  and the user stays in comment mode to pick the next thing. */
  commentsSent?: number;
  /** How the attached session was captured: live recording or rolling replay buffer. */
  sessionSource?: "recording" | "replay";
  /** Bumped by every reset. An async result carries the run it began in,
   *  and one from a run the user has since closed is dropped. */
  run: number;
}

export type FlowAction =
  /** The widget was opened on the chooser. */
  | { type: "open" }
  /** Start marking up a screenshot. `reEdit` re-opens saved marks from a form. */
  | { type: "mark"; reEdit?: boolean }
  /** Cancel re-editing a screenshot's markup: back to its form. */
  | { type: "cancelMark" }
  /** The marks are done: on to the form. */
  | { type: "marked" }
  /** Start a feature request. */
  | { type: "feature" }
  /** Start commenting on the live page. */
  | { type: "comment" }
  /** Back to the feature form without its screenshot. */
  | { type: "dropScreenshot" }
  | { type: "record"; recording: Recording }
  /** Stop that recording (the user's click or the duration cap; once). */
  | { type: "stop"; recording: Recording }
  | { type: "stopped"; run: number }
  /** Snapshot and attach the rolling replay buffer. */
  | { type: "attachReplay" }
  | { type: "attached"; run: number }
  | { type: "submit" }
  | { type: "sent"; run: number; issueId: string; url?: string }
  | { type: "failed"; run: number; message: string; retry: boolean }
  /** Back from an error to the form, with what was in it. */
  | { type: "retry" }
  | { type: "reset" };

export const initialFlow = (open: boolean): Flow => ({
  step: open ? { name: "choosing" } : { name: "idle" },
  kind: "bug",
  run: 0,
});

/** Whether a new report may start: a host's `start()` must not restart one
 *  under way. */
export const canStart = (flow: Flow): boolean => flow.step.name === "idle" || flow.step.name === "choosing";

/** The form a report is written in, kept mounted (hidden) through the steps
 *  that come back to it, so what the user typed or said survives them. */
export function formMounted(flow: Flow): boolean {
  const { step } = flow;
  if (step.name === "submitting") return true;
  if (step.name === "error") return step.retry;
  if (flow.kind === "feature") return step.name === "requesting" || step.name === "marking";
  if (step.name === "marking" && step.fromComposing) return true;
  return step.name === form(flow).name;
}

/** Whether closing the widget here loses something a form can't hold on to: a
 *  recording, a send, or marks not finished yet. A comment only once something
 *  on the page is picked, which the flow doesn't know. */
export const losesOnClose = ({ step }: Flow): boolean =>
  step.name === "marking" ||
  step.name === "recording" ||
  step.name === "stopping" ||
  step.name === "attaching" ||
  step.name === "submitting";

/** The form this report is written in. */
const form = ({ kind, comment }: Flow): Step =>
  comment ? { name: "commenting" } : kind === "feature" ? { name: "requesting" } : { name: "composing" };

/**
 * The next state, or `flow` itself when the action does not apply where the
 * flow is. Every step change goes through here, so a second click, a late
 * promise or a host's `start()` mid-report can't move the flow somewhere it
 * shouldn't be.
 */
export function reduceFlow(flow: Flow, action: FlowAction): Flow {
  const { step } = flow;
  const to = (next: Step, kind = flow.kind): Flow => ({ ...flow, step: next, kind });
  // Results of async work only count in the run that started it.
  if ("run" in action && action.run !== flow.run) return flow;

  switch (action.type) {
    case "open":
      if (step.name === "idle") return to({ name: "choosing" });
      if (step.name === "error" && step.retry) return to(form(flow));
      return flow;
    case "mark":
      if (step.name === "composing") return to({ name: "marking", fromComposing: true });
      if (step.name === "requesting" && action.reEdit) return to({ name: "marking", reEdit: true });
      return canStart(flow) || step.name === "requesting" ? to({ name: "marking" }) : flow;
    case "cancelMark":
      if (step.name === "marking" && step.fromComposing) return to({ name: "composing" });
      if (step.name === "marking" && step.reEdit) return to(form(flow));
      return flow;
    case "marked":
      return step.name === "marking" ? to(form(flow)) : flow;
    case "feature":
      return canStart(flow) ? to({ name: "requesting" }, "feature") : flow;
    case "comment":
      return canStart(flow) ? { ...to({ name: "commenting" }, "bug"), comment: true } : flow;
    case "dropScreenshot":
      return flow.kind === "feature" && (step.name === "marking" || step.name === "requesting")
        ? to({ name: "requesting" })
        : flow;
    case "record":
      return canStart(flow)
        ? { ...to({ name: "recording", recording: action.recording }, "bug"), sessionSource: "recording" }
        : flow;
    case "stop":
      return step.name === "recording" && step.recording === action.recording ? to({ name: "stopping" }) : flow;
    case "stopped":
      return step.name === "stopping" ? to({ name: "composing" }) : flow;
    case "attachReplay":
      return canStart(flow) ? { ...to({ name: "attaching" }, "bug"), sessionSource: "replay" } : flow;
    case "attached":
      return step.name === "attaching" ? to({ name: "composing" }) : flow;
    case "submit":
      return step.name === form(flow).name ? to({ name: "submitting" }) : flow;
    case "sent":
      if (step.name !== "submitting") return flow;
      // A comment goes straight back to picking, so several can be left in
      // one go; its pin is what says it was sent.
      return flow.comment
        ? { ...to({ name: "commenting" }), commentsSent: (flow.commentsSent ?? 0) + 1 }
        : to({ name: "done", issueId: action.issueId, ...(action.url ? { url: action.url } : {}) });
    case "failed":
      return step.name === "submitting" ||
        step.name === "recording" ||
        step.name === "stopping" ||
        step.name === "attaching"
        ? to({ name: "error", message: action.message, retry: action.retry })
        : flow;
    case "retry":
      return step.name === "error" && step.retry ? to(form(flow)) : flow;
    case "reset":
      return { step: { name: "idle" }, kind: "bug", run: flow.run + 1 };
  }
}
