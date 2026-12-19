/**
 * Runs `run` once the pointer has rested on something for `ms`, not as it
 * sweeps past on the way elsewhere. `leave` calls it off.
 */
export function hoverIntent(run: () => void, ms = 80): { enter: () => void; leave: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const leave = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  return {
    enter() {
      leave();
      timer = setTimeout(() => {
        timer = undefined;
        run();
      }, ms);
    },
    leave,
  };
}
