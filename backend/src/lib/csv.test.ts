import { describe, expect, it } from "vitest";

import type { IssueExportRecord, IssueRecord } from "../store/types.ts";
import { CSV_BOM, CSV_HEADERS, csvDisposition, escapeCsvCell, formatCsvRow, issueToCsvRow } from "./csv.ts";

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
    attachments: null,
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
    expect(escapeCsvCell("\n=1+1")).toBe(`"'\n=1+1"`);
    expect(escapeCsvCell("  =1+1")).toBe("'  =1+1");
    expect(escapeCsvCell("＝1+1")).toBe("'＝1+1");
    expect(escapeCsvCell("a=1")).toBe("a=1");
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

describe("csvDisposition", () => {
  const day = new Date("2026-07-04T10:00:00.000Z");

  it("names the file after the project and the day, with nothing that could break the header", () => {
    expect(csvDisposition("Acme / Web App (Prod)!", day)).toBe(
      'attachment; filename="acme-web-app-prod-issues-2026-07-04.csv"',
    );
    expect(csvDisposition('evil"\r\nname', day)).toBe('attachment; filename="evil-name-issues-2026-07-04.csv"');
    expect(csvDisposition("!!!", day)).toBe('attachment; filename="project-issues-2026-07-04.csv"');
  });

  it("keeps a name in any script, beside one in ASCII", () => {
    expect(csvDisposition("日本語 アプリ", day)).toBe(
      `attachment; filename="project-issues-2026-07-04.csv"; filename*=UTF-8''${encodeURIComponent("日本語-アプリ-issues-2026-07-04.csv")}`,
    );
    // half of an emoji can't be encoded
    expect(csvDisposition("app\ud83d", day)).toBe('attachment; filename="app-issues-2026-07-04.csv"');
  });
});

describe("issueToCsvRow", () => {
  it("formats every column in header order", () => {
    expect(CSV_BOM).toBe("\uFEFF");
    expect(formatCsvRow(CSV_HEADERS)).toBe(`${CSV_HEADERS.join(",")}\r\n`);

    const line = issueToCsvRow(sampleIssue(), {
      projectName: "Acme",
      reportUrl: "https://app.example.com/projects/proj_1/issues/iss_1",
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
    });

    expect(line).toBe(
      [
        "iss_1",
        "Acme",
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
        "https://app.example.com/projects/proj_1/issues/iss_1",
        "2026-06-15T12:00:00.000Z",
        "2026-06-15T13:30:00.000Z",
      ].join(",") + "\r\n",
    );
  });

  it("produces byte-identical CSV rows for lean IssueExportRecord and full IssueRecord", () => {
    const ctx = {
      projectName: "Acme",
      reportUrl: "https://app.example.com/projects/proj_1/issues/iss_1",
    };

    const cases: IssueRecord[] = [
      sampleIssue(),
      sampleIssue({
        text: null,
        crash: {
          kind: "crash",
          at: 1_700_000_000_000,
          exception: "NSRangeException",
          reason: "Index out of bounds",
          appVersion: "2.0.0",
          build: "10",
          stackHead: "0 App 0x001",
          stackLines: 5,
        },
        metadata: {
          ...sampleIssue().metadata,
          platform: "ios",
          consoleErrors: [],
        },
      }),
      sampleIssue({
        text: null,
        crash: null,
        metadata: {
          ...sampleIssue().metadata,
          title: "",
          url: "https://app.example.com/settings/billing",
          consoleErrors: ["Only one error"],
        },
      }),
      sampleIssue({
        text: null,
        crash: null,
        metadata: {
          ...sampleIssue().metadata,
          title: "",
          url: "",
          app: { id: "com.acme.ios", name: "Acme Mobile", version: "1.0.0", build: "1" },
          consoleErrors: [],
        },
      }),
    ];

    for (const full of cases) {
      const lean: IssueExportRecord = {
        id: full.id,
        projectId: full.projectId,
        createdAt: full.createdAt,
        status: full.status,
        priority: full.priority,
        statusChangedAt: full.statusChangedAt,
        assigneeId: full.assigneeId,
        kind: full.kind,
        text: full.text,
        crash: full.crash,
        consoleErrorCount: full.metadata.consoleErrors.length,
        metadata: {
          url: full.metadata.url,
          title: full.metadata.title,
          ...(full.metadata.platform !== undefined && { platform: full.metadata.platform }),
          ...(full.metadata.identity !== undefined && { identity: full.metadata.identity }),
          ...(full.metadata.app !== undefined && { app: full.metadata.app }),
          userAgent: full.metadata.userAgent,
          viewport: full.metadata.viewport,
        },
      };
      expect(issueToCsvRow(lean, ctx)).toBe(issueToCsvRow(full, ctx));
    }
  });
});
