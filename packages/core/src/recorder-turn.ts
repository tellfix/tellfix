// rrweb keeps its recorder in module state (where events go, the node ids,
// whether it is recording), so a second `record()` takes over the first one's
// events and stopping either stops both. The page therefore has one recorder
// at a time, and this decides whose: a recording the user started goes first,
// then the oldest replay buffer. A recorder this package did not start (the
// host's own, on the same copy of rrweb) can't be seen from here.

/** Something that records in the background and gives way when told. Both
 *  calls may repeat, and neither may throw. */
export interface BackgroundRecorder {
  start(): void;
  stop(): void;
}

let recordings = 0;
const background: BackgroundRecorder[] = [];

function settle(): void {
  const next = recordings === 0 ? background[0] : undefined;
  // stopped first: rrweb must be free before the next one starts
  for (const recorder of background) if (recorder !== next) recorder.stop();
  next?.start();
}

/** Take rrweb for a recording the user started. Call what it returns once
 *  that recording's rrweb has stopped. */
export function takeRrweb(): () => void {
  recordings += 1;
  settle();
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    recordings -= 1;
    settle();
  };
}

/** Run `recorder` whenever rrweb is free, until the function it returns is
 *  called. */
export function runInBackground(recorder: BackgroundRecorder): () => void {
  background.push(recorder);
  settle();
  return () => {
    const at = background.indexOf(recorder);
    if (at === -1) return;
    background.splice(at, 1);
    recorder.stop();
    settle();
  };
}
