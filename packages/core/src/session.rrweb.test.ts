import { afterEach, describe, expect, it, vi } from "vitest";
import { startReplayBuffer, type ReplayBuffer, type StartReplayBufferOptions } from "./replay-buffer.ts";
import { startSessionRecording } from "./session.ts";
import { createTellfix } from "./tellfix.ts";
import type { Report, Transport } from "./transport.ts";

// session.test.ts stubs rrweb to check the options it is given. This file runs
// the real recorder, to prove those options do what the privacy policy says.

// jsdom has no Blob.stream(): take gzipJson's no-CompressionStream path.
vi.stubGlobal("CompressionStream", undefined);

const readText = (blob: Blob) =>
  new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });

const start = location.href;
afterEach(() => {
  history.replaceState(null, "", start);
  document.body.innerHTML = "";
});

it("records the page but masks rich-text editors and the address's secrets", async () => {
  history.replaceState(null, "", "/reset?token=abc123&step=2");
  document.body.innerHTML = `<p>visible words</p><div contenteditable="true"><p id="ed">first draft</p></div>`;

  const rec = startSessionRecording({ audio: false });
  await rec.ready;
  // typing into the editor, and pasting a new node into it
  const editor = document.querySelector("[contenteditable]");
  const line = document.getElementById("ed")?.firstChild;
  if (!editor || !line) throw new Error("fixture");
  line.textContent = "typed later";
  const pasted = document.createElement("span");
  pasted.textContent = "pasted words";
  editor.appendChild(pasted);
  await new Promise((r) => setTimeout(r, 20));
  const log = await readText((await rec.stop()).session);

  expect(log).toContain("visible words");
  for (const typed of ["first draft", "typed later", "pasted words", "abc123"]) expect(log).not.toContain(typed);
  expect(log).toContain("/reset?token=redacted&step=2");
});

it("snapshots the page again on resume, so what changed while paused is in the replay", async () => {
  document.body.innerHTML = `<p>before the pause</p>`;
  const rec = startSessionRecording({ audio: false });
  await rec.ready;
  rec.pause();
  const modal = document.createElement("div");
  modal.textContent = "opened while paused";
  document.body.appendChild(modal);
  await new Promise((r) => setTimeout(r, 20));
  rec.resume();
  await new Promise((r) => setTimeout(r, 20));
  const { events } = JSON.parse(await readText((await rec.stop()).session)) as {
    events: { type: number }[];
  };

  // rrweb's EventType.FullSnapshot: the first, and one more after the resume
  const snapshots = events.filter((e) => e.type === 2);
  expect(snapshots).toHaveLength(2);
  expect(JSON.stringify(snapshots[1])).toContain("opened while paused");
});

describe("the replay buffer", () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const say = (text: string) => {
    const p = document.createElement("p");
    p.textContent = text;
    document.body.appendChild(p);
    // rrweb hears of it from a MutationObserver
    return sleep(5);
  };
  const reports: Report[] = [];
  const transport: Transport = {
    send: async (report) => {
      reports.push(report);
      return { id: "1" };
    },
  };
  const running: { stop: () => void }[] = [];
  const buffer = async (options?: StartReplayBufferOptions) => {
    const kept = startReplayBuffer(options);
    running.push(kept);
    await kept.ready;
    return kept;
  };
  const text = (kept: ReplayBuffer) => JSON.stringify(kept.snapshot());
  const count = (log: string, words: string) => log.split(words).length - 1;
  const logOf = async (rec: ReturnType<typeof startSessionRecording>) => readText((await rec.stop()).session);
  afterEach(() => {
    for (const one of running.splice(0)) one.stop();
    reports.length = 0;
  });

  it("masks inputs and rich-text editors and scrubs the page's address", async () => {
    history.replaceState(null, "", "/checkout?api_key=supersecret&step=1");
    document.body.innerHTML = `<p>visible words</p><input value="typed-secret" /><div contenteditable="true"><p>private note</p></div>`;
    const log = text(await buffer());
    expect(log).toContain("visible words");
    for (const secret of ["typed-secret", "private note", "supersecret"]) expect(log).not.toContain(secret);
    expect(log).toContain("/checkout?api_key=redacted&step=1");
  });

  it("stays out of a recording, and goes on after it", async () => {
    const kept = await buffer();
    await say("before it");
    const rec = startSessionRecording({ audio: false });
    await rec.ready;
    await say("during it");
    const log = await logOf(rec);
    expect(count(log, "during it")).toBe(1);

    await say("after it");
    expect(kept.snapshot()).toHaveLength(2);
    expect(count(text(kept), "before it")).toBe(2); // the change, and the page after the recording
    expect(count(text(kept), "after it")).toBe(1);
    // each part plays on its own: Meta, then the page
    for (const part of kept.snapshot()) expect(part.slice(0, 2).map((e) => e.type as number)).toEqual([4, 2]);
  });

  it("goes on after a recording that was cancelled, even before it began", async () => {
    const tellfix = createTellfix({
      transport,
      replayBuffer: true,
      recording: { audio: false },
      loader: { recorder: () => import("rrweb"), rasteriser: () => Promise.reject(new Error("no canvas in jsdom")) },
    });
    running.push({ stop: () => tellfix.destroy() });
    tellfix.startReplay?.();
    await vi.waitFor(() => expect(tellfix.hasReplay?.()).toBe(true));
    const draft = tellfix.draft();

    draft.startRecording();
    draft.cancel();
    await sleep(5);
    await say("after the first");
    const rec = draft.startRecording();
    await rec.ready;
    draft.cancel();
    await sleep(5);
    await say("after the second");

    await draft.attachReplay();
    await draft.submit({ text: "it broke" });
    const log = await readText(reports[0]?.session as Blob);
    // each as the change it was, and the first again in the page after the second
    expect(count(log, "after the first")).toBe(2);
    expect(count(log, "after the second")).toBe(1);
  });

  it("lets one of two buffers record at a time", async () => {
    const first = await buffer();
    const second = await buffer();
    await say("on the page");
    expect(count(text(first), "on the page")).toBe(1);
    expect(second.hasEvents()).toBe(false);

    first.stop();
    expect(second.hasEvents()).toBe(true);
    await say("later on");
    expect(count(text(second), "later on")).toBe(1);
  });

  it("carries no more than its window while the page is busy", async () => {
    const kept = await buffer({ windowMs: 200 });
    for (let i = 0; i < 80; i++) await say(`line ${i}`);
    const events = kept.snapshot().flat();
    expect(Date.now() - (events[0]?.timestamp ?? 0)).toBeLessThanOrEqual(210);
    expect(JSON.stringify(events.at(-1))).toContain("line 79");
  });

  it("sends nothing from before a quiet spell", async () => {
    const kept = await buffer({ windowMs: 200 });
    await say("a private thing");
    document.querySelector("p")?.remove();
    await sleep(300);
    const quiet = kept.snapshot();
    expect(quiet).toHaveLength(1);
    expect(JSON.stringify(quiet)).not.toContain("a private thing");

    await say("back again");
    const log = text(kept);
    expect(log).toContain("back again");
    expect(log).not.toContain("a private thing");
  });

  it("forgets the screen of a user who signed out or changed", async () => {
    const tellfix = createTellfix({
      transport,
      identity: { id: "a" },
      replayBuffer: true,
      loader: { recorder: () => import("rrweb"), rasteriser: () => Promise.reject(new Error("no canvas in jsdom")) },
    });
    running.push({ stop: () => tellfix.destroy() });
    tellfix.startReplay?.();
    await vi.waitFor(() => expect(tellfix.hasReplay?.()).toBe(true));
    const attached = async () => {
      const draft = tellfix.draft();
      await draft.attachReplay();
      await draft.submit({ text: "it broke" });
      return readText(reports.at(-1)?.session as Blob);
    };
    const show = async (words: string) => {
      document.body.innerHTML = "";
      await say(words);
    };

    await show("balance of A");
    // the same person, better known: nothing to forget
    tellfix.identify({ id: "a", email: "a@app.test" });
    expect(await attached()).toContain("balance of A");

    // signed out before the page has changed
    tellfix.identify(null);
    await show("signed out");
    expect(tellfix.hasReplay?.()).toBe(true);
    const guest = await attached();
    expect(guest).toContain("signed out");
    expect(guest).not.toContain("balance of A");

    // a guest who signs in is the same person at the same screen
    tellfix.identify({ id: "b" });
    await show("balance of B");
    expect(await attached()).toContain("signed out");
    tellfix.identify({ id: "c" });
    await show("balance of C");
    const other = await attached();
    expect(other).toContain("balance of C");
    expect(other).not.toContain("balance of B");
  });
});
