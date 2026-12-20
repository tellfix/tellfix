import type { Issue, StoredFile } from "@tellfix/shared";

import type { Client } from "./client.ts";
import type { Io } from "./io.ts";
import {
  appEvents,
  appSteps,
  clock,
  MAX_SESSION_BYTES,
  sessionEvents,
  sessionStart,
  sessionSteps,
  sessionText,
  SessionTooBigError,
  type Step,
} from "./steps.ts";
import { timelineLines, withTrail } from "./timeline.ts";

// What `issue view` saves: every file a report came with, on disk where an
// agent can open it, and the session replay read into steps. A link alone
// isn't enough: an agent has to know to fetch it, our own file links need
// the login, and an image is only seen once it is a file.

/** Stills from a recording: one every this many seconds. */
const FRAME_EVERY_S = 2;
/** At most this many, which covers the widget's 60-second cap. */
const MAX_FRAMES = 40;
/** The longest ffmpeg may take over one recording. */
const FFMPEG_TIMEOUT_MS = 60_000;

export interface SavedFiles {
  dir: string;
  /** `Label: path` rows, in the order they print. */
  rows: (readonly [string, string])[];
  /** The same for `--json`: a name to a path, or to paths for frames. */
  files: Record<string, string | string[]>;
  /** What the session replay shows the user doing, when there is one, with
   *  the page's requests and console messages merged in on its clock. */
  steps?: Step[];
  /** Where `steps` came from: a web session replay, or an app's events. */
  stepsFrom?: "session" | "app";
  /** What this run wrote, as names inside `dir` (`frames/01.jpg`). */
  wrote: string[];
}

/** The folder a report's files go in when no `--dir` is given: inside the
 *  folder the command runs in, where an agent working there can read them. */
export function defaultDir(io: Io, issue: Issue): string {
  return io.join(io.cwd, ".tellfix", "issues", issue.id.replaceAll(/[^\w-]/g, "_"));
}

/** The part of a key after its first dot: `recording.webm` is `webm`. */
function extension(file: StoredFile, fallback: string): string {
  const name = file.key.split("/").pop() ?? "";
  const dot = name.indexOf(".");
  const ext = dot === -1 ? "" : name.slice(dot + 1).replace(/\.gz$/, "");
  return /^[a-z0-9]{1,5}$/i.test(ext) ? ext.toLowerCase() : fallback;
}

interface Wanted {
  name: string;
  label: string;
  file: StoredFile | undefined;
  base: string;
  ext: string;
}

/** The files a report came with that have a link to fetch them by. */
function attached(issue: Issue): Wanted[] {
  const wanted: Wanted[] = [
    { name: "screenshot", label: "Screenshot", file: issue.screenshot, base: "screenshot", ext: "png" },
    { name: "closeUp", label: "Close-up", file: issue.crop, base: "close-up", ext: "png" },
    { name: "recording", label: "Recording", file: issue.video, base: "recording", ext: "webm" },
    { name: "voiceNote", label: "Voice note", file: issue.audio, base: "voice-note", ext: "webm" },
    { name: "session", label: "Session replay", file: issue.session, base: "session", ext: "json" },
    { name: "events", label: "App steps", file: issue.events, base: "events", ext: "json" },
    { name: "crash", label: "Crash", file: issue.crash, base: "crash", ext: "json" },
  ];
  return wanted.filter((w) => w.file?.url);
}

export function hasFiles(issue: Issue): boolean {
  return attached(issue).length > 0;
}

/** The names this writes. Only these are ever removed, and only when the
 *  list of what an earlier run wrote names them. */
const OURS =
  /^((screenshot|close-up|recording|voice-note)\.[a-z0-9]{1,5}|session\.json|events\.json|crash\.json|steps\.txt|report\.txt|frames\/\d{2}\.jpg)$/;
const OUR_FRAME = /^\d{2}\.jpg$/;
/** What the last run wrote in a folder, a name a line. */
const WROTE = ".tellfix-files";

/** What an earlier run wrote in the folder, so one report's files are never
 *  mixed with another's (a shorter recording leaves fewer stills). Nothing
 *  it didn't write: `--dir` can hold the person's own files, `steps.txt`
 *  among them. */
async function clearOld(io: Io, dir: string): Promise<void> {
  const listed = io.join(dir, WROTE);
  const list = await io.files.read(listed);
  if (list === null) return;
  for (const name of list.split("\n")) {
    if (OURS.test(name)) await io.files.remove(io.join(dir, ...name.split("/")));
  }
  await io.files.remove(listed);
}

/** Records what this run wrote, for the next one to clear. */
async function noteWritten(io: Io, saved: SavedFiles): Promise<void> {
  const names = saved.wrote.filter((name) => OURS.test(name));
  await io.files.write(io.join(saved.dir, WROTE), `${[...names, "report.txt"].join("\n")}\n`);
}

/** In the person's own folder, a file by a name this would write that no
 *  earlier run wrote (those were just cleared) is theirs: stop before
 *  writing anything, rather than replace it. */
async function refuseToOverwrite(io: Io, dir: string, present: readonly Wanted[]): Promise<void> {
  const names = present.flatMap((w) =>
    w.name === "session" || w.name === "events"
      ? [`${w.name}.json`, "steps.txt"]
      : w.name === "crash"
        ? ["crash.json"]
        : [`${w.base}.${w.file ? extension(w.file, w.ext) : w.ext}`],
  );
  for (const name of [...names, "report.txt"]) {
    if (await io.files.exists(io.join(dir, name))) {
      throw new Error(`${name} is already there, and isn't from an earlier tellfix run; pick another --dir`);
    }
  }
}

/** Saves every file `issue` came with into `dir`. Null when it came with
 *  none. A file that can't be fetched is a row saying why, not a failure:
 *  the rest of the report is still worth having. */
export async function saveFiles(
  io: Io,
  client: Client,
  issue: Issue,
  dir: string,
  /** The folder is the person's own (`--dir`), not `.tellfix/issues/<id>`. */
  theirs = false,
): Promise<SavedFiles | null> {
  const present = attached(issue);
  // An earlier report's files go even when this one has none to replace them.
  await clearOld(io, dir);
  if (present.length === 0) return null;
  if (theirs) await refuseToOverwrite(io, dir, present);

  const fetched = await Promise.all(
    present.map(async (w) => ({ ...w, got: await client.download(w.file?.url ?? "") })),
  );
  const saved: SavedFiles = { dir, rows: [], files: {}, wrote: [] };
  /** Writes `file` into the folder and lists it. */
  const keep = async (name: string, label: string, file: string, body: string | Uint8Array, note?: string) => {
    const path = io.join(dir, file);
    await io.files.write(path, body);
    saved.wrote.push(file);
    saved.files[name] = path;
    saved.rows.push([label, note ? `${path} (${note})` : path]);
    return path;
  };

  for (const w of fetched) {
    if (!w.got.ok) {
      const next =
        w.got.status === 401 ? "the server wouldn't give it to this login" : "run the command again for a fresh link";
      saved.rows.push([w.label, `not saved: ${w.got.why}; ${next}`]);
      continue;
    }
    if (w.name === "session") {
      let text: string;
      let events: unknown[];
      try {
        text = await sessionText(w.got.bytes);
        events = sessionEvents(text);
      } catch (error) {
        const why =
          error instanceof SessionTooBigError
            ? `it unpacks to more than ${MAX_SESSION_BYTES / 1024 / 1024} MB`
            : "the file is not a session log";
        saved.rows.push([w.label, `not saved: ${why}`]);
        continue;
      }
      // As the widget sent it, unzipped: `{ v, events, audioOffsetMs }`, so
      // the voice still lines up with the replay.
      await keep("session", w.label, "session.json", text, `${events.length} rrweb events`);
      let steps: Step[];
      try {
        steps = sessionSteps(events);
      } catch {
        // A log too strange to read into steps is still saved, and the
        // report still prints.
        steps = [];
      }
      if (steps.length === 0) continue;
      saved.steps = withTrail(steps, issue.metadata, sessionStart(events));
      saved.stepsFrom = "session";
      await keep("steps", "Steps", "steps.txt", `${timelineLines(saved.steps).join("\n")}\n`);
      continue;
    }
    if (w.name === "events") {
      // An app's steps, as it sent them: `{ v, events }`.
      const text = new TextDecoder().decode(w.got.bytes);
      let events: unknown[];
      try {
        events = appEvents(text);
      } catch {
        saved.rows.push([w.label, "not saved: the file is not an app's event log"]);
        continue;
      }
      await keep("events", w.label, "events.json", text, `${events.length} events`);
      // A web report's replay has the steps already; an app report has no replay.
      if (saved.steps) continue;
      const steps = appSteps(events, issue.crash);
      if (steps.length === 0) continue;
      saved.steps = steps;
      saved.stepsFrom = "app";
      await keep("steps", "Steps", "steps.txt", `${timelineLines(steps).join("\n")}\n`);
      continue;
    }
    if (w.name === "crash") {
      await keep("crash", w.label, "crash.json", w.got.bytes, "the whole stack");
      continue;
    }
    const file = `${w.base}.${w.file ? extension(w.file, w.ext) : w.ext}`;
    const path = await keep(w.name, w.label, file, w.got.bytes);
    if (w.name === "recording") await frames(io, path, dir, saved);
  }
  await noteWritten(io, saved);
  return saved;
}

/** Stills from a recording, for an agent that reads images but can't play a
 *  video. ffmpeg does it when it's installed; nothing else here can. */
async function frames(io: Io, recording: string, dir: string, saved: SavedFiles): Promise<void> {
  const into = io.join(dir, "frames");
  // Stills already there aren't from this run (ours were cleared): they're
  // the person's, so ffmpeg mustn't write over them or be counted with them.
  // Any case: on macOS and Windows `01.JPG` is the file ffmpeg would write.
  if ((await io.files.list(into)).some((name) => /^\d{2}\.jpg$/i.test(name))) {
    saved.rows.push(["Frames", `none: ${into} already holds stills of its own`]);
    return;
  }
  // An empty file makes the folder, which ffmpeg won't do itself.
  await io.files.write(io.join(into, ".keep"), "");
  const ran = await io.exec(
    "ffmpeg",
    [
      "-v",
      "error",
      "-y",
      "-i",
      recording,
      "-vf",
      `fps=1/${FRAME_EVERY_S},scale='min(1280,iw)':-2`,
      "-frames:v",
      String(MAX_FRAMES),
      io.join(into, "%02d.jpg"),
    ],
    FFMPEG_TIMEOUT_MS,
  );
  await io.files.remove(io.join(into, ".keep"));
  const stills = (await io.files.list(into)).filter((name) => OUR_FRAME.test(name));
  if (ran === "missing") {
    saved.rows.push(["Frames", "none: install ffmpeg to get stills from the recording"]);
    return;
  }
  if (ran === "failed" || stills.length === 0) {
    // Whatever it wrote before it failed is half a set: none of it stays.
    for (const name of stills) await io.files.remove(io.join(into, name));
    saved.rows.push(["Frames", "none: ffmpeg could not read the recording"]);
    return;
  }
  saved.files.frames = stills.map((name) => io.join(into, name));
  saved.wrote.push(...stills.map((name) => `frames/${name}`));
  const last = clock((stills.length - 1) * FRAME_EVERY_S * 1000);
  saved.rows.push([
    "Frames",
    `${into} (${stills.length} stills, one every ${FRAME_EVERY_S} s: 01.jpg is 0:00, ${stills.at(-1) ?? ""} is ${last})`,
  ]);
}

/** Keeps the default folder out of git without touching the repo's own
 *  .gitignore: a .gitignore in `.tellfix/issues/`, the folder only this
 *  writes, that ignores everything. One already there gets the rule added
 *  when it lacks it, so it can't let a report through. */
export async function ignoreInGit(io: Io): Promise<void> {
  const path = io.join(io.cwd, ".tellfix", "issues", ".gitignore");
  const found = await io.files.read(path);
  // The last rule wins in git, so `*` has to be last: a `!name` after it
  // would let that report back in.
  const rules = (found ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  if (rules.at(-1) === "*") return;
  const rule = "# Reports saved by `tellfix issue view`. Not part of the code.\n*\n";
  await io.files.write(path, found ? `${found.replace(/\n?$/, "\n")}${rule}` : rule);
}
