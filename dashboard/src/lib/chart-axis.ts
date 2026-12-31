/** The top of the axis: at least `maxVal`, and a multiple of 3 so the two
 *  ticks between it and 0 are whole numbers. */
export function niceMax(maxVal: number): number {
  if (maxVal <= 3) return 3;
  const magnitude = 10 ** Math.floor(Math.log10(maxVal));
  const scaled = maxVal / magnitude;
  let step: number;
  if (scaled <= 1.2) step = 1.2;
  else if (scaled <= 1.5) step = 1.5;
  else if (scaled <= 2.4) step = 2.4;
  else if (scaled <= 3) step = 3;
  else if (scaled <= 4.5) step = 4.5;
  else if (scaled <= 6) step = 6;
  else if (scaled <= 7.5) step = 7.5;
  else if (scaled <= 9) step = 9;
  else step = 12;
  const candidate = Math.ceil(step * magnitude);
  return Math.max(3, Math.ceil(candidate / 3) * 3);
}
