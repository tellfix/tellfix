import { describe, expect, it } from "vitest";
import type { Recording } from "@tellfix/core";
import { canStart, formMounted, initialFlow, reduceFlow, type Flow, type FlowAction } from "./flow.ts";

const recording = (): Recording => ({
  maxMs: 60_000,
  ready: Promise.resolve(),
  annotations: {
    show: () => {},
    undo: () => false,
    remove: () => false,
    count: () => 0,
    inView: () => [],
    clear: () => {},
  },
  micActive: () => false,
  setMicMuted: () => {},
  pause: () => {},
  resume: () => {},
  isPaused: () => false,
  stop: async () => {},
});
const run = (actions: FlowAction[], from: Flow = initialFlow(true)) => actions.reduce(reduceFlow, from);

describe("reduceFlow", () => {
  it("starts one report at a time", () => {
    const marking = run([{ type: "mark" }]);
    expect(marking.step.name).toBe("marking");
    expect(canStart(marking)).toBe(false);
    // a host's start("record") mid-markup changes nothing
    expect(reduceFlow(marking, { type: "record", recording: recording() })).toBe(marking);
    expect(reduceFlow(marking, { type: "feature" })).toBe(marking);
  });

  it("stops a recording once, through stopping, onto the composer", () => {
    const rec = recording();
    const recordingFlow = run([{ type: "record", recording: rec }]);
    expect(recordingFlow.sessionSource).toBe("recording");
    const stopping = reduceFlow(recordingFlow, { type: "stop", recording: rec });
    expect(stopping.step.name).toBe("stopping");
    // the cap and the click both asking
    expect(reduceFlow(stopping, { type: "stop", recording: rec })).toBe(stopping);
    const composing = reduceFlow(stopping, { type: "stopped", run: 0 });
    expect(composing.step.name).toBe("composing");
    expect(composing.sessionSource).toBe("recording");
    expect(reduceFlow(composing, { type: "reset" }).sessionSource).toBeUndefined();
  });

  it("drops a result from a run the user has closed", () => {
    const rec = recording();
    const stopping = run([
      { type: "record", recording: rec },
      { type: "stop", recording: rec },
    ]);
    const reopened = run([{ type: "reset" }, { type: "open" }], stopping);
    expect(reopened.run).toBe(1);
    expect(reduceFlow(reopened, { type: "stopped", run: 0 })).toBe(reopened);
    expect(reduceFlow(reopened, { type: "failed", run: 0, message: "x", retry: false })).toBe(reopened);

    const submitting = run([{ type: "feature" }, { type: "submit" }]);
    const closed = reduceFlow(submitting, { type: "reset" });
    expect(reduceFlow(closed, { type: "sent", run: submitting.run, issueId: "late" })).toBe(closed);
  });

  it("brings a failed send back to its form, kept mounted all the way", () => {
    const composing = run([{ type: "mark" }, { type: "marked" }]);
    expect(composing.step.name).toBe("composing");
    const submitting = reduceFlow(composing, { type: "submit" });
    expect(formMounted(submitting)).toBe(true);
    const failed = reduceFlow(submitting, { type: "failed", run: 0, message: "Offline", retry: true });
    expect(failed.step).toEqual({ name: "error", message: "Offline", retry: true });
    expect(formMounted(failed)).toBe(true);
    expect(reduceFlow(failed, { type: "retry" }).step.name).toBe("composing");

    const feature = run([{ type: "feature" }, { type: "submit" }]);
    const featureFailed = reduceFlow(feature, { type: "failed", run: 0, message: "x", retry: true });
    expect(reduceFlow(featureFailed, { type: "retry" }).step.name).toBe("requesting");
  });

  it("offers no retry for a recording that failed", () => {
    const rec = recording();
    const failed = run([
      { type: "record", recording: rec },
      { type: "failed", run: 0, message: "Couldn't load widget-capture.js", retry: false },
    ]);
    expect(failed.step.name).toBe("error");
    expect(formMounted(failed)).toBe(false);
    expect(reduceFlow(failed, { type: "retry" })).toBe(failed);
    expect(reduceFlow(failed, { type: "open" })).toBe(failed);
  });

  it("recovers a retryable error back to its form on open", () => {
    const bugFailed = run([
      { type: "mark" },
      { type: "marked" },
      { type: "submit" },
      { type: "failed", run: 0, message: "Signed out", retry: true },
    ]);
    expect(reduceFlow(bugFailed, { type: "open" }).step.name).toBe("composing");

    const featureFailed = run([
      { type: "feature" },
      { type: "submit" },
      { type: "failed", run: 0, message: "Signed out", retry: true },
    ]);
    expect(reduceFlow(featureFailed, { type: "open" }).step.name).toBe("requesting");

    const commentFailed = run([
      { type: "comment" },
      { type: "submit" },
      { type: "failed", run: 0, message: "Signed out", retry: true },
    ]);
    expect(reduceFlow(commentFailed, { type: "open" }).step.name).toBe("commenting");
  });

  it("sends only from the form its kind uses", () => {
    expect(reduceFlow(initialFlow(true), { type: "submit" }).step.name).toBe("choosing");
    const bugOnFeatureForm = { ...run([{ type: "feature" }]), kind: "bug" as const };
    expect(reduceFlow(bugOnFeatureForm, { type: "submit" })).toBe(bugOnFeatureForm);
  });

  it("takes a feature request's screenshot as a detour back to its form", () => {
    const marking = run([{ type: "feature" }, { type: "mark" }]);
    expect(marking).toMatchObject({ kind: "feature", step: { name: "marking" } });
    expect(formMounted(marking)).toBe(true);
    expect(reduceFlow(marking, { type: "marked" }).step.name).toBe("requesting");
    expect(reduceFlow(marking, { type: "dropScreenshot" }).step.name).toBe("requesting");
  });

  it("writes a comment in its popover, kept mounted through a failed send", () => {
    const commenting = run([{ type: "comment" }]);
    expect(commenting).toMatchObject({ kind: "bug", comment: true, step: { name: "commenting" } });
    expect(canStart(commenting)).toBe(false);
    expect(formMounted(commenting)).toBe(true);
    // a host's start() mid-comment changes nothing
    expect(reduceFlow(commenting, { type: "mark" })).toBe(commenting);
    expect(reduceFlow(commenting, { type: "comment" })).toBe(commenting);

    const submitting = reduceFlow(commenting, { type: "submit" });
    expect(submitting.step.name).toBe("submitting");
    expect(formMounted(submitting)).toBe(true);
    const failed = reduceFlow(submitting, { type: "failed", run: 0, message: "x", retry: true });
    expect(formMounted(failed)).toBe(true);
    expect(reduceFlow(failed, { type: "retry" }).step.name).toBe("commenting");

    // sent: straight back to picking the next one, counting as it goes
    const sent = reduceFlow(submitting, { type: "sent", run: 0, issueId: "i1" });
    expect(sent).toMatchObject({ step: { name: "commenting" }, comment: true, commentsSent: 1 });
    const again = run([{ type: "submit" }, { type: "sent", run: 0, issueId: "i2" }], sent);
    expect(again.commentsSent).toBe(2);

    const reset = reduceFlow(again, { type: "reset" });
    expect(reset).toEqual({ step: { name: "idle" }, kind: "bug", run: 1 });
    // the next screenshot is a plain bug report again
    expect(run([{ type: "open" }, { type: "mark" }, { type: "marked" }], reset).step.name).toBe("composing");
  });

  it("resets to idle as a bug report, in a new run", () => {
    const reset = run([{ type: "feature" }, { type: "reset" }]);
    expect(reset).toEqual({ step: { name: "idle" }, kind: "bug", run: 1 });
  });

  it("allows returning from composing to marking while keeping Composer mounted, and cancelling back", () => {
    const initial = run([{ type: "mark" }]);
    expect(initial.step).toEqual({ name: "marking" });
    expect(formMounted(initial)).toBe(false);
    // cancelMark is a no-op during initial marking
    expect(reduceFlow(initial, { type: "cancelMark" })).toBe(initial);

    const composing = reduceFlow(initial, { type: "marked" });
    expect(composing.step.name).toBe("composing");

    const reEditing = reduceFlow(composing, { type: "mark" });
    expect(reEditing.step).toEqual({ name: "marking", fromComposing: true });
    expect(formMounted(reEditing)).toBe(true);

    expect(reduceFlow(reEditing, { type: "cancelMark" }).step.name).toBe("composing");
    expect(reduceFlow(reEditing, { type: "marked" }).step.name).toBe("composing");
  });

  it("allows re-editing markup from requesting while keeping FeatureComposer mounted, and cancelling back", () => {
    const requesting = run([{ type: "feature" }]);
    const freshMark = reduceFlow(requesting, { type: "mark" });
    expect(freshMark.step).toEqual({ name: "marking" });
    // cancelMark is a no-op during a fresh feature screenshot (uses dropScreenshot instead)
    expect(reduceFlow(freshMark, { type: "cancelMark" })).toBe(freshMark);

    const backToFeature = reduceFlow(freshMark, { type: "marked" });
    expect(backToFeature.step.name).toBe("requesting");

    const reEditing = reduceFlow(backToFeature, { type: "mark", reEdit: true });
    expect(reEditing.step).toEqual({ name: "marking", reEdit: true });
    expect(formMounted(reEditing)).toBe(true);

    expect(reduceFlow(reEditing, { type: "cancelMark" }).step.name).toBe("requesting");
    expect(reduceFlow(reEditing, { type: "marked" }).step.name).toBe("requesting");
  });

  it("attaches a retroactive replay through attaching onto composing, and handles errors and stale runs", () => {
    const attaching = run([{ type: "attachReplay" }]);
    expect(attaching).toMatchObject({ step: { name: "attaching" }, kind: "bug", sessionSource: "replay" });
    expect(canStart(attaching)).toBe(false);

    const composing = reduceFlow(attaching, { type: "attached", run: 0 });
    expect(composing.step.name).toBe("composing");
    expect(composing.sessionSource).toBe("replay");

    const failed = reduceFlow(attaching, { type: "failed", run: 0, message: "Replay too large", retry: false });
    expect(failed.step).toEqual({ name: "error", message: "Replay too large", retry: false });

    const reopened = run([{ type: "reset" }, { type: "open" }], attaching);
    expect(reopened.sessionSource).toBeUndefined();
    expect(reduceFlow(reopened, { type: "attached", run: 0 })).toBe(reopened);
  });
});
