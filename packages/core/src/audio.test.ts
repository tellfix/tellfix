import { afterEach, describe, expect, it, vi } from "vitest";
import { STOP_GRACE_MS, startAudioRecording } from "./audio.ts";

// jsdom has neither a mic nor MediaRecorder; both are stood in for here.
const trackStop = vi.fn();
const stream = { getTracks: () => [{ stop: trackStop }] } as unknown as MediaStream;

class FakeRecorder {
  static isTypeSupported: (mime: string) => boolean = () => true;
  static throwOnCreate = false;
  /** A recorder that never reports back from stop(). */
  static silent = false;
  static nextMimeType: string | undefined = undefined;
  static nextChunkType = "";
  static last: FakeRecorder | null = null;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  state: "inactive" | "recording" | "paused" = "inactive";
  mimeType: string;
  options: MediaRecorderOptions | undefined;
  stops = 0;
  pauses = 0;
  resumes = 0;
  constructor(_stream: MediaStream, options?: MediaRecorderOptions) {
    if (FakeRecorder.throwOnCreate) throw new Error("NotSupportedError");
    this.options = options;
    this.mimeType = FakeRecorder.nextMimeType ?? options?.mimeType ?? "";
    FakeRecorder.last = this;
  }
  start() {
    this.state = "recording";
  }
  pause() {
    if (this.state !== "recording") return;
    this.pauses += 1;
    this.state = "paused";
  }
  resume() {
    if (this.state !== "paused") return;
    this.resumes += 1;
    this.state = "recording";
  }
  stop() {
    this.stops += 1;
    // a real MediaRecorder ignores stop() once inactive
    if (this.state === "inactive") return;
    this.state = "inactive";
    if (FakeRecorder.silent) return;
    queueMicrotask(() => this.finish());
  }
  /** What the browser does when the recorder stops, by request or not. */
  finish() {
    this.state = "inactive";
    this.ondataavailable?.({
      data: new Blob(["voice"], FakeRecorder.nextChunkType ? { type: FakeRecorder.nextChunkType } : undefined),
    });
    this.onstop?.();
  }
}

function stubMedia() {
  vi.stubGlobal("navigator", {
    mediaDevices: { getUserMedia: vi.fn(async () => stream) },
  });
  vi.stubGlobal("MediaRecorder", FakeRecorder);
}

afterEach(() => {
  vi.unstubAllGlobals();
  trackStop.mockClear();
  FakeRecorder.isTypeSupported = () => true;
  FakeRecorder.throwOnCreate = false;
  FakeRecorder.silent = false;
  FakeRecorder.nextMimeType = undefined;
  FakeRecorder.nextChunkType = "";
  FakeRecorder.last = null;
  vi.useRealTimers();
});

describe("startAudioRecording", () => {
  it("resolves every stop() with the one clip", async () => {
    stubMedia();
    const rec = await startAudioRecording();
    const first = rec.stop();
    const second = rec.stop();
    expect(second).toBe(first);
    expect((await first).size).toBeGreaterThan(0);
    // a late caller still gets an answer rather than a promise that never settles
    await expect(rec.stop()).resolves.toBe(await first);
    expect(trackStop).toHaveBeenCalledOnce();
  });

  it("hands over what was caught when the mic went away before stop()", async () => {
    stubMedia();
    const rec = await startAudioRecording();
    // the headset disconnects: the track ends and the recorder stops itself
    FakeRecorder.last?.finish();
    const clip = await rec.stop();
    expect(clip.size).toBeGreaterThan(0);
    expect(FakeRecorder.last?.stops).toBe(0);
    expect(trackStop).toHaveBeenCalledOnce();
  });

  it("settles even when the recorder never reports back", async () => {
    vi.useFakeTimers();
    stubMedia();
    FakeRecorder.silent = true;
    const rec = await startAudioRecording();
    const clip = rec.stop();
    await vi.advanceTimersByTimeAsync(STOP_GRACE_MS);
    await expect(clip).resolves.toBeInstanceOf(Blob);
    expect(trackStop).toHaveBeenCalledOnce();
  });

  it("lets the mic go when the recorder can't be created", async () => {
    stubMedia();
    FakeRecorder.throwOnCreate = true;
    await expect(startAudioRecording()).rejects.toThrow("NotSupportedError");
    expect(trackStop).toHaveBeenCalledOnce();
  });

  it("pauses and resumes MediaRecorder without ending the clip", async () => {
    stubMedia();
    const rec = await startAudioRecording();
    rec.pause();
    expect(FakeRecorder.last?.state).toBe("paused");
    expect(FakeRecorder.last?.pauses).toBe(1);
    // idempotent when already paused
    rec.pause();
    expect(FakeRecorder.last?.pauses).toBe(1);

    rec.resume();
    expect(FakeRecorder.last?.state).toBe("recording");
    expect(FakeRecorder.last?.resumes).toBe(1);
    // idempotent when already recording
    rec.resume();
    expect(FakeRecorder.last?.resumes).toBe(1);

    const clip = await rec.stop();
    expect(clip.size).toBeGreaterThan(0);
    expect(trackStop).toHaveBeenCalledOnce();
  });

  it("lets the mic go when stopped while paused, so the browser's recording light goes off", async () => {
    stubMedia();
    const rec = await startAudioRecording();
    rec.pause();
    await rec.stop();
    expect(FakeRecorder.last?.stops).toBe(1);
    expect(trackStop).toHaveBeenCalledOnce();
  });

  it("falls back to audio/mp4 on Safari and preserves codec-qualified recorder mimeType", async () => {
    stubMedia();
    FakeRecorder.isTypeSupported = (mime) => mime === "audio/mp4";
    FakeRecorder.nextMimeType = "audio/mp4;codecs=mp4a.40.2";

    const rec = await startAudioRecording();
    expect(FakeRecorder.last?.options).toEqual({ mimeType: "audio/mp4" });
    const clip = await rec.stop();
    expect(clip.type).toBe("audio/mp4;codecs=mp4a.40.2");
  });

  it("constructs MediaRecorder without mimeType when none match and falls back to chunk type", async () => {
    stubMedia();
    FakeRecorder.isTypeSupported = () => false;
    FakeRecorder.nextMimeType = "";
    FakeRecorder.nextChunkType = "audio/mp4";

    const rec = await startAudioRecording();
    expect(FakeRecorder.last?.options).toBeUndefined();
    const clip = await rec.stop();
    expect(clip.type).toBe("audio/mp4");
  });

  it("never labels a clip with a type that isn't audio", async () => {
    stubMedia();
    // a recorder that calls its audio-only output video
    FakeRecorder.isTypeSupported = (mime) => mime === "audio/mp4";
    FakeRecorder.nextMimeType = "video/mp4";
    expect((await (await startAudioRecording()).stop()).type).toBe("audio/mp4");

    // nothing says what it is: the server reads the container from the bytes
    FakeRecorder.isTypeSupported = () => false;
    FakeRecorder.nextMimeType = "";
    FakeRecorder.nextChunkType = "";
    expect((await (await startAudioRecording()).stop()).type).toBe("audio/webm");
  });
});
