import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  dateFrom,
  detectCsv,
  ImportFileError,
  kindFrom,
  linksIn,
  parseCsv,
  parseImportFile,
  priorityFrom,
  statusFrom,
} from "./import-file.ts";

const fixture = (name: string) => readFileSync(new URL(`./test/fixtures/${name}`, import.meta.url), "utf8");

describe("parseCsv", () => {
  it("reads quoted commas, doubled quotes and line breaks, and drops a BOM and blank lines", () => {
    const text = '﻿a,b,c\r\n1,"x, y","say ""hi""\nthere"\r\n\r\n2,,\n';
    expect(parseCsv(text)).toEqual([
      ["a", "b", "c"],
      ["1", "x, y", 'say "hi"\nthere'],
      ["2", "", ""],
    ]);
  });

  it("refuses a file cut off inside quotes", () => {
    expect(() => parseCsv('a\n"open')).toThrow(ImportFileError);
  });
});

describe("mapping values", () => {
  it("reads a tool's statuses as ours: done is resolved, won't fix is closed with a reason", () => {
    expect(statusFrom("To Do")).toEqual({ status: "open" });
    expect(statusFrom("in-progress")).toEqual({ status: "in_progress" });
    expect(statusFrom("Backlog")).toEqual({ status: "new" });
    expect(statusFrom("DONE")).toEqual({ status: "resolved" });
    expect(statusFrom("closed")).toEqual({ status: "resolved" });
    expect(statusFrom("Won't fix")).toEqual({ status: "closed", closeReason: "wont_fix" });
    expect(statusFrom("Duplicate")).toEqual({ status: "closed", closeReason: "duplicate" });
    expect(statusFrom("Waiting on customer")).toBeNull();
    expect(statusFrom("")).toBeNull();
  });

  it("reads priorities and severities", () => {
    expect(priorityFrom("Critical")).toBe("urgent");
    expect(priorityFrom("major")).toBe("high");
    expect(priorityFrom("Normal")).toBe("medium");
    expect(priorityFrom("minor")).toBe("low");
    expect(priorityFrom("Not set")).toBe("none");
    expect(priorityFrom("whenever")).toBeNull();
  });

  it("reads a feature request from the type, and anything else as a bug", () => {
    expect(kindFrom("Feature request")).toBe("feature");
    expect(kindFrom("Suggestion")).toBe("feature");
    expect(kindFrom("Bug")).toBe("bug");
    expect(kindFrom("")).toBe("bug");
  });

  it("reads ISO-like dates, a zoneless one as UTC, and leaves an ambiguous one alone", () => {
    expect(dateFrom("2025-03-04 05:06:07 UTC")).toBe("2025-03-04T05:06:07.000Z");
    expect(dateFrom("2025-03-04 05:06:07")).toBe("2025-03-04T05:06:07.000Z");
    expect(dateFrom("2025-03-05")).toBe("2025-03-05T00:00:00.000Z");
    expect(dateFrom("2025-03-06T09:00:00+01:00")).toBe("2025-03-06T08:00:00.000Z");
    expect(dateFrom("05/03/2025")).toBeNull();
    expect(dateFrom("")).toBeNull();
  });

  it("finds every link in a cell", () => {
    expect(linksIn("https://a.test/1.png, https://a.test/2.log\nhttp://b.test/x")).toEqual([
      "https://a.test/1.png",
      "https://a.test/2.log",
      "http://b.test/x",
    ]);
    expect(linksIn("none here")).toEqual([]);
  });
});

describe("a BugHerd export", () => {
  const parsed = parseImportFile("tasks.csv", fixture("bugherd-tasks.csv"));

  it("is told from its columns", () => {
    expect(parsed.format).toBe("bugherd");
  });

  it("maps each task's columns, and keeps the rest as details", () => {
    const [first] = parsed.items;
    expect(first).toEqual({
      source: "bugherd",
      originalId: "101",
      text: "Logo is blurry on retina screens",
      kind: "bug",
      status: "open",
      priority: "urgent",
      pageUrl: "https://shop.test/",
      reporterName: "Ada Lovelace",
      reporterEmail: "ada@shop.test",
      createdAt: "2025-03-04T05:06:07.000Z",
      screenshotUrl: "https://files.bugherd.test/101.png",
      sourceUrl: "https://www.bugherd.test/projects/1/tasks/101",
      userAgent: "Chrome 120 on macOS 14",
      fields: [
        { label: "Tags", value: "design, header" },
        { label: "Assigned To", value: "Grace" },
        { label: "Site", value: "Acme Shop" },
        { label: "Resolution", value: "2560x1440" },
      ],
    });
    expect(parsed.unmapped).toEqual(["Tags", "Assigned To", "Site", "Resolution"]);
  });

  it("keeps a multi-line description and splits several attachments", () => {
    const second = parsed.items[1];
    expect(second?.text).toBe('Checkout total is wrong\nafter applying a coupon, "SAVE10" shows 0');
    expect(second).toMatchObject({ status: "in_progress", priority: "medium", createdAt: "2025-03-05T00:00:00.000Z" });
    expect(second?.attachmentUrls).toEqual([
      "https://files.bugherd.test/102-a.png",
      "https://files.bugherd.test/102-b.log",
    ]);
  });

  it("keeps what it can't read as details rather than guessing", () => {
    const third = parsed.items[2];
    expect(third).toMatchObject({ originalId: "103", status: "resolved", priority: "low" });
    expect(third?.pageUrl).toBeUndefined();
    expect(third?.createdAt).toBeUndefined();
    expect(third?.fields).toEqual(
      expect.arrayContaining([
        { label: "Reported", value: "05/03/2025" },
        { label: "Page", value: "/about" },
      ]),
    );
  });

  it("leaves a task a bug when the file has no type column", () => {
    // BugHerd has no type column; a request stays a bug unless the file says.
    expect(parsed.items[3]).toMatchObject({ originalId: "104", kind: "bug", status: "new" });
  });

  it("names the rows it can't send, by their row in the spreadsheet", () => {
    expect(parsed.items).toHaveLength(4);
    expect(parsed.problems).toEqual([
      { row: 6, error: "no id" },
      { row: 7, error: "105: no title or description" },
    ]);
  });
});

describe("a Marker.io export", () => {
  const parsed = parseImportFile("issues.csv", fixture("markerio-issues.csv"));

  it("is told from its columns, and maps each issue", () => {
    expect(parsed.format).toBe("markerio");
    expect(parsed.problems).toEqual([]);
    expect(parsed.items[0]).toEqual({
      source: "markerio",
      originalId: "MK-1",
      title: "Button is grey",
      text: "The Pay button looks disabled but works",
      kind: "bug",
      status: "open",
      priority: "high",
      pageUrl: "https://shop.test/pay",
      reporterName: "Grace Hopper",
      reporterEmail: "grace@shop.test",
      createdAt: "2025-06-01T10:00:00.000Z",
      screenshotUrl: "https://cdn.marker.test/MK-1.png",
      sourceUrl: "https://app.marker.test/i/MK-1",
      userAgent: "Safari 17 on iOS 17",
      fields: [
        { label: "Type", value: "Bug" },
        { label: "Labels", value: "ui,payments" },
        { label: "Assignee", value: "Ada" },
        { label: "Custom: Plan", value: "Pro" },
      ],
    });
  });

  it("maps suggestions to feature requests, and statuses it knows", () => {
    expect(parsed.items.map((item) => [item.originalId, item.kind, item.status, item.closeReason])).toEqual([
      ["MK-1", "bug", "open", undefined],
      ["MK-2", "feature", "in_progress", undefined],
      ["MK-3", "bug", "resolved", undefined],
      ["MK-4", "bug", "closed", "wont_fix"],
      ["MK-5", "bug", undefined, undefined],
    ]);
  });

  it("keeps a status it doesn't know as a detail, and leaves the report new", () => {
    expect(parsed.items[4]?.fields).toContainEqual({ label: "Status in markerio", value: "Waiting on customer" });
    expect(parsed.items[4]?.priority).toBe("urgent");
  });
});

describe("other files", () => {
  it("reads Tellfix's JSON, with the source at the top or on each item, and a numeric id", () => {
    const parsed = parseImportFile(
      "reports.json",
      JSON.stringify({
        source: "jira",
        items: [
          { originalId: "J-1", title: "One", status: "open", fields: [{ label: "Epic", value: "Billing" }] },
          { id: 2, text: "Two", source: "linear" },
          { title: "No id" },
          "nope",
        ],
      }),
    );
    expect(parsed.format).toBe("json");
    expect(parsed.items).toEqual([
      {
        source: "jira",
        originalId: "J-1",
        title: "One",
        status: "open",
        fields: [{ label: "Epic", value: "Billing" }],
      },
      { source: "linear", originalId: "2", text: "Two" },
    ]);
    expect(parsed.problems).toEqual([
      { row: 3, error: "no originalId" },
      { row: 4, error: "not an object" },
    ]);
  });

  it("reads a bare array of items with --source", () => {
    const parsed = parseImportFile("x.json", '[{"originalId":"1","text":"a"}]', { source: "trello" });
    expect(parsed.items).toEqual([{ source: "trello", originalId: "1", text: "a" }]);
    const without = parseImportFile("x.json", '[{"originalId":"1","text":"a"}]');
    expect(without.problems[0]?.error).toContain("no source");
  });

  it("reads another tool's CSV with --from csv and --source", () => {
    const csv = "Key,Summary,Status\nABC-1,Broken,In Review\n";
    const parsed = parseImportFile("jira.csv", csv, { from: "csv", source: "Jira" });
    expect(parsed.items).toEqual([
      { source: "jira", originalId: "ABC-1", title: "Broken", kind: "bug", status: "in_progress" },
    ]);
    expect(() => parseImportFile("jira.csv", csv, { from: "csv" })).toThrow("--source");
  });

  it("asks whose a CSV is when its columns don't say, and refuses one without ids or text", () => {
    expect(() => parseImportFile("x.csv", "Key,Summary\n1,a\n")).toThrow("--from");
    expect(() => parseImportFile("x.csv", "Summary\na\n", { from: "bugherd" })).toThrow("No id column");
    expect(() => parseImportFile("x.csv", "ID,Owner\n1,a\n", { from: "markerio" })).toThrow("No title or description");
    expect(() => parseImportFile("x.json", "{oops")).toThrow("Not valid JSON");
  });

  it("detects a tool only on columns that are its own", () => {
    expect(detectCsv(["Local Task ID", "Requester"])).toBe("bugherd");
    expect(detectCsv(["Issue ID", "Website URL"])).toBe("markerio");
    expect(detectCsv(["ID", "Title"])).toBeNull();
  });
});
