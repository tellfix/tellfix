export interface AudioRecorder {
  /** Finish and resolve the clip. Safe to call more than once: every call
   *  gets the same clip. Always settles: a recorder that already stopped on
   *  its own (the mic went away mid-recording) hands over what it caught, and
   *  one that never reports back is given `STOP_GRACE_MS`. */
  stop: () => Promise<Blob>;
  /** Pause recording without ending the clip or releasing the mic. */
  pause: () => void;
  /** Resume a paused recording. */
  resume: () => void;
  /** The live mic stream, for a level meter. Analyse this rather than opening
   *  the mic a second time. */
  stream: MediaStream;
}

const PREFERRED_MIMES = [
  "audio/webm",
  "audio/webm;codecs=opus",
  "audio/mp4",
  "audio/mp4;codecs=mp4a.40.2",
  "audio/ogg;codecs=opus",
  "audio/ogg",
] as const;

function pickAudioMime(): string | undefined {
  if (typeof MediaRecorder.isTypeSupported !== "function") return undefined;
  return PREFERRED_MIMES.find((mime) => MediaRecorder.isTypeSupported(mime));
}

/** How long stop() waits for the recorder's last chunk before settling with
 *  what it has. */
export const STOP_GRACE_MS = 2_000;

/** Start recording from the mic; resolve a handle whose stop() yields the Blob. */
export async function startAudioRecording(): Promise<AudioRecorder> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const release = () => stream.getTracks().forEach((t) => t.stop());
  const chunks: Blob[] = [];
  let chosenMime: string | undefined;
  let rec: MediaRecorder | undefined;

  // Handled from the start, not only from stop(): a recorder whose track ends
  // (a Bluetooth headset dropping out) stops itself, fires `stop` once, and
  // ignores a later stop() call. Waiting for that event in stop() would wait
  // forever.
  let settle: () => void = () => {};
  let grace: ReturnType<typeof setTimeout> | undefined;
  const clip = new Promise<Blob>((resolve) => {
    let done = false;
    settle = () => {
      if (done) return;
      done = true;
      clearTimeout(grace);
      release();
      // The recorder's own type first, but only an audio one: some recorders
      // report "" or a video type for an audio-only stream, which the server
      // would refuse. It reads the bytes for the real container anyway.
      const type =
        [rec?.mimeType, ...chunks.map((c) => c.type), chosenMime].find((t) => t?.startsWith("audio/")) ??
        "audio/webm";
      resolve(new Blob(chunks, { type }));
    };
  });

  try {
    chosenMime = pickAudioMime();
    rec = new MediaRecorder(stream, chosenMime ? { mimeType: chosenMime } : undefined);
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    rec.onstop = settle;
    rec.onerror = settle;
    rec.start();
  } catch (err) {
    // The mic is open but nothing will ever record it: let it go, or the
    // browser's recording indicator stays on until the page closes.
    release();
    throw err;
  }

  const recorder = rec;
  let stopping = false;
  return {
    stream,
    pause: () => {
      if (!stopping && recorder.state === "recording") recorder.pause();
    },
    resume: () => {
      if (!stopping && recorder.state === "paused") recorder.resume();
    },
    stop: () => {
      if (!stopping) {
        stopping = true;
        if (recorder.state !== "inactive") recorder.stop();
        // The `stop` event normally follows within a frame; don't let one
        // that never comes hold up the upload.
        grace = setTimeout(settle, STOP_GRACE_MS);
      }
      return clip;
    },
  };
}
