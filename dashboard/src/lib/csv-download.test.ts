import { describe, expect, it } from "vitest";

import { mergeCsvExports, parseFilenameFromDisposition } from "./csv-download";

const HEADER =
  "id,title,text,status,priority,kind,assignee,tags,reporter_name,reporter_email,url,platform,user_agent,viewport,console_error_count,screenshot_url,created_at,status_changed_at";

describe("parseFilenameFromDisposition", () => {
  it("extracts quoted or unquoted filenames and strips path separators", () => {
    expect(parseFilenameFromDisposition('attachment; filename="acme-issues-2026-07-04.csv"', "fallback.csv")).toBe(
      "acme-issues-2026-07-04.csv",
    );
    expect(parseFilenameFromDisposition("attachment; filename=plain.csv", "fallback.csv")).toBe("plain.csv");
    expect(parseFilenameFromDisposition('attachment; filename="../bad/name.csv"', "fallback.csv")).toBe(
      "..badname.csv",
    );
    expect(parseFilenameFromDisposition(null, "fallback.csv")).toBe("fallback.csv");
    const full = `filename*=UTF-8''${encodeURIComponent("日本語-issues.csv")}`;
    expect(parseFilenameFromDisposition(`attachment; filename="project-issues.csv"; ${full}`, "f.csv")).toBe(
      "日本語-issues.csv",
    );
    expect(parseFilenameFromDisposition(`attachment; filename="a.csv"; filename*=UTF-8''%E6%`, "f.csv")).toBe("a.csv");
  });
});

describe("mergeCsvExports", () => {
  it("merges multi-project CSVs with embedded newlines and sorts newest-first or by priority", () => {
    const csvA =
      "\uFEFF" +
      HEADER +
      "\r\n" +
      'iss_a,"Line 1\nLine 2","Line 1\nLine 2",open,low,bug,,t1,Ada,ada@example.com,https://a.test,web,UA,1280x720,0,,2026-07-02T10:00:00.000Z,\r\n';
    const csvB =
      "\uFEFF" +
      HEADER +
      "\r\n" +
      "iss_b,Urgent bug,'=1+1,open,urgent,bug,,t2,Bob,bob@example.com,https://b.test,web,UA,1280x720,2,,2026-07-01T10:00:00.000Z,\r\n";

    const newest = mergeCsvExports([csvA, csvB], "newest");
    expect(newest.startsWith("\uFEFF")).toBe(true);
    // iss_a is newer than iss_b
    expect(newest.indexOf("iss_a")).toBeLessThan(newest.indexOf("iss_b"));
    // Formula prefix is preserved verbatim without double-prefixing
    expect(newest).toContain("'=1+1");
    expect(newest).not.toContain("''=1+1");
    // Only one header row
    expect(newest.split(HEADER)).toHaveLength(2);

    const byPriority = mergeCsvExports([csvA, csvB], "priority");
    // iss_b (urgent) comes before iss_a (low)
    expect(byPriority.indexOf("iss_b")).toBeLessThan(byPriority.indexOf("iss_a"));
  });
});
