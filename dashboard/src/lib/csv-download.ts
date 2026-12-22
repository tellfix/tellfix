const CSV_BOM = "\uFEFF";

const PRIORITY_RANK: Record<string, number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
  none: 4,
};

function decoded(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

/** Extracts a safe download filename from a Content-Disposition header. */
export function parseFilenameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  // the name in full, for one that isn't plain ASCII
  const encoded = /filename\*=UTF-8''([^;\s]+)/i.exec(header)?.[1];
  const quoted = /filename="([^"]+)"/i.exec(header);
  const raw = (encoded && decoded(encoded)) ?? quoted?.[1] ?? /filename=([^;\s]+)/i.exec(header)?.[1];
  if (!raw) return fallback;
  const cleaned = raw.replace(/[/\\]/g, "").trim();
  return cleaned || fallback;
}

/** Reads UTF-8 text from a Blob across browser and jsdom environments. */
export async function readBlobText(blob: Blob): Promise<string> {
  if (typeof blob.text === "function") {
    return blob.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read CSV blob"));
    reader.readAsText(blob, "utf8");
  });
}

/** Triggers a browser file download for a CSV Blob without navigating away. */
export function triggerCsvDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Safari starts reading it only after this returns
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

interface ParsedCsvRecord {
  raw: string;
  fields: string[];
}

/**
 * Splits an RFC 4180 CSV string into records, preserving each record's exact
 * raw text (without trailing CRLF/LF) and its parsed cell values. Handles
 * quoted fields containing commas, escaped quotes, and embedded newlines.
 */
function splitCsvRecords(input: string): ParsedCsvRecord[] {
  const text = input.startsWith(CSV_BOM) ? input.slice(1) : input;
  const records: ParsedCsvRecord[] = [];
  let recordStart = 0;
  let field = "";
  let fields: string[] = [];
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field === "") {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      const raw = text.slice(recordStart, i);
      fields.push(field);
      if (raw.length > 0 || fields.length > 1) {
        records.push({ raw, fields });
      }
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      recordStart = i + 1;
      field = "";
      fields = [];
    } else {
      field += ch;
    }
  }

  if (recordStart < text.length) {
    fields.push(field);
    records.push({ raw: text.slice(recordStart), fields });
  }
  return records;
}

/**
 * Merges multiple project CSV exports into a single UTF-8 BOM CSV string,
 * deduplicating headers while preserving server-escaped cell values and
 * sorting merged rows by the active sort order.
 */
export function mergeCsvExports(csvTexts: readonly string[], sort: "newest" | "priority"): string {
  let headerRaw = "";
  let idIdx = 0;
  let priorityIdx = -1;
  let createdAtIdx = -1;

  const rows: Array<{ raw: string; id: string; priority: string; createdAt: string }> = [];

  for (const text of csvTexts) {
    const records = splitCsvRecords(text);
    const header = records[0];
    if (!header) continue;
    if (!headerRaw) {
      headerRaw = header.raw;
      idIdx = header.fields.indexOf("id");
      priorityIdx = header.fields.indexOf("priority");
      createdAtIdx = header.fields.indexOf("created_at");
    }
    for (let i = 1; i < records.length; i += 1) {
      const rec = records[i];
      if (!rec) continue;
      rows.push({
        raw: rec.raw,
        id: idIdx >= 0 ? (rec.fields[idIdx] ?? "") : "",
        priority: priorityIdx >= 0 ? (rec.fields[priorityIdx] ?? "none") : "none",
        createdAt: createdAtIdx >= 0 ? (rec.fields[createdAtIdx] ?? "") : "",
      });
    }
  }

  if (!headerRaw) return "";

  rows.sort((a, b) => {
    if (sort === "priority") {
      const diff = (PRIORITY_RANK[a.priority] ?? 4) - (PRIORITY_RANK[b.priority] ?? 4);
      if (diff !== 0) return diff;
    }
    const timeDiff = b.createdAt.localeCompare(a.createdAt);
    if (timeDiff !== 0) return timeDiff;
    return b.id.localeCompare(a.id);
  });

  const lines = [headerRaw, ...rows.map((r) => r.raw)];
  return `${CSV_BOM}${lines.join("\r\n")}\r\n`;
}
