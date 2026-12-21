import { describe, expect, it } from "vitest";

import type { IssueRecord } from "../store/types.ts";
import { CSV_BOM, CSV_HEADERS, escapeCsvCell, formatCsvRow, issueToCsvRow, sanitizeCsvFilename } from "./csv.ts";

function sampleIssue(overrides: Partial<IssueRecord> = {}): IssueRecord {
  return {
    id: "iss_1",
    projectId: "proj_1",
    createdAt: new Date("2026-06-15T12:00:00.000Z"),
    status: "open",
    priority: "high",
    closeReason: null,
    statusChangedAt: new Date("2026-06-15T13:30:00.000Z"),
    duplicateOf: null,
    assigneeId: "user_1",
    embedding: null,
    kind: "bug",
    importance: null,
    featureId: null,
    text: "Checkout button fails when promo code is empty",
    screenshotKey: "shots/1.png",
    cropKey: null,
    videoKey: null,
    videoMime: null,
    videoTranscript: null,
    videoTranscriptStatus: null,
    sessionKey: null,
    eventsKey: null,
    crashKey: null,
    crash: null,
    audioKey: null,
    audioMime: null,
    audioTranscript: null,
    audioTranscriptStatus: null,
    region: null,
    metadata: {
      url: "https://app.example.com/checkout",
      title: "Checkout",
      viewport: { width: 1440, height: 900 },
      devicePixelRatio: 2,
      userAgent: "Mozilla/5.0 Chrome/131",
      language: "en-US",
      timezone: "UTC",
      consoleErrors: ["TypeError: undefined", "RangeError: invalid"],
      identity: { name: "Ada Lovelace", email: "ada@example.com" },
      platform: "web",
    },
    importSource: null,
    importId: null,
    receiptEmailSentAt: null,
    resolutionEmailSentAt: null,
    ...overrides,
  };
}

describe("escapeCsvCell", () => {
  it("neutralizes spreadsheet formula prefixes (=, +, -, @, tab, CR)", () => {
    expect(escapeCsvCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(escapeCsvCell("+1+1")).toBe("'+1+1");
    expect(escapeCsvCell("-2+3")).toBe("'-2+3");
    expect(escapeCsvCell("@cmd")).toBe("'@cmd");
    expect(escapeCsvCell("\t=1+1")).toBe("'\t=1+1");
    expect(escapeCsvCell("\r=1+1")).toBe(`"'\r=1+1"`);
  });

  it("escapes quotes, commas, and newlines per RFC 4180", () => {
    expect(escapeCsvCell("hello, world")).toBe('"hello, world"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell("line1\nline2")).toBe('"line1\nline2"');
    expect(escapeCsvCell('=HYPERLINK("https://evil.test","click")')).toBe(
      `"'=HYPERLINK(""https://evil.test"",""click"")"`,
    );
  });

  it("returns empty string for null or undefined", () => {
    expect(escapeCsvCell(null)).toBe("");
    expect(escapeCsvCell(undefined)).toBe("");
    expect(escapeCsvCell(0)).toBe("0");
  });
});

describe("sanitizeCsvFilename", () => {
  it("produces a sanitized ASCII filename with project slug and date", () => {
    const fixedDate = new Date("2026-07-04T10:00:00.000Z");
    expect(sanitizeCsvFilename("Acme / Web App (Prod)!", fixedDate)).toBe("acme-web-app-prod-issues-2026-07-04.csv");
    expect(sanitizeCsvFilename('evil"\r\nname', fixedDate)).toBe("evil-name-issues-2026-07-04.csv");
    expect(sanitizeCsvFilename("!!!", fixedDate)).toBe("project-issues-2026-07-04.csv");
  });
});

describe("issueToCsvRow", () => {
  it("formats all 18 columns in header order", () => {
    expect(CSV_BOM).toBe("\uFEFF");
    expect(CSV_HEADERS).toHaveLength(18);
    expect(formatCsvRow(CSV_HEADERS)).toBe(`${CSV_HEADERS.join(",")}\r\n`);

    const line = issueToCsvRow(sampleIssue(), {
      assignee: { id: "user_1", name: "Grace Hopper", email: "grace@example.com" },
      tags: [
        {
          id: "t1",
          projectId: "proj_1",
          name: "checkout",
          slug: "checkout",
          description: null,
          createdAt: new Date("2026-01-01T00:00:00Z"),
        },
        {
          id: "t2",
          projectId: "proj_1",
          name: "p0",
          slug: "p0",
          description: null,
          createdAt: new Date("2026-01-01T00:00:00Z"),
        },
      ],
      screenshotUrl: "https://files.example.com/shots/1.png",
    });

    expect(line).toBe(
      [
        "iss_1",
        "Checkout button fails when promo code is empty",
        "Checkout button fails when promo code is empty",
        "open",
        "high",
        "bug",
        "Grace Hopper",
        '"checkout, p0"',
        "Ada Lovelace",
        "ada@example.com",
        "https://app.example.com/checkout",
        "web",
        "Mozilla/5.0 Chrome/131",
        "1440x900",
        "2",
        "https://files.example.com/shots/1.png",
        "2026-06-15T12:00:00.000Z",
        "2026-06-15T13:30:00.000Z",
      ].join(",") + "\r\n",
    );
  });
});
