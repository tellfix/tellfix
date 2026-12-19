/** Rows under their headers, columns padded to line up. Plain text, no
 *  colour: the same to a person, a pipe and an agent. */
export function table(headers: readonly string[], rows: readonly (readonly string[])[]): string[] {
  const widths = headers.map((header, column) =>
    Math.max(header.length, ...rows.map((row) => (row[column] ?? "").length)),
  );
  const line = (cells: readonly string[]) =>
    cells
      .map((cell, column) => (column === cells.length - 1 ? cell : cell.padEnd(widths[column] ?? 0)))
      .join("  ")
      .trimEnd();
  return [line(headers), ...rows.map(line)];
}

/** Text on one line, cut to `max` characters. */
export function oneLine(text: string, max: number, options?: { trimEnd?: boolean }): string {
  const flat = text.replaceAll(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const head = flat.slice(0, max - 1);
  return `${options?.trimEnd === false ? head : head.trimEnd()}…`;
}

/** An ISO time to the minute, in UTC, which reads the same on every machine. */
export function when(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** `Label:   value` lines, values lined up; rows without a value are left out. */
export function fields(rows: readonly (readonly [string, string | undefined])[], gap = "  "): string[] {
  const shown = rows.filter((row): row is readonly [string, string] => Boolean(row[1]));
  const width = Math.max(0, ...shown.map(([label]) => label.length)) + 1;
  return shown.map(([label, value]) => `${`${label}:`.padEnd(width)}${gap}${value}`);
}

export function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}
