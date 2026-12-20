import type { Issue } from "@tellfix/shared";
import { describe, expect, it } from "vitest";

import { when } from "./format.ts";
import { formatIssueLines, indent, saidIn, STEPS_SHOWN } from "./issue-format.ts";
import type { Step } from "./steps.ts";

function sampleIssue(over: Partial<Issue> = {}): Issue {
  return {
    id: "i-42",
    projectId: "p-1",
    kind: "bug",
    status: "open",
    priority: "high",
    createdAt: "2026-11-30T14:05:12.000Z",
    text: "Checkout fails",
    metadata: {
      url: "https://shop.test/checkout",
      title: "Checkout",
      userAgent: "Mozilla/5.0",
      viewport: { width: 1280, height: 800 },
      devicePixelRatio: 2,
      language: "en-GB",
      timezone: "Europe/London",
      consoleErrors: [],
    },
    ...over,
  };
}

describe("saidIn", () => {
  it("picks typed text, then voice transcript, then recording transcript", () => {
    expect(
      saidIn(
        sampleIssue({ text: "  typed  ", audio: { key: "a", url: "u", mime: "audio/webm", transcript: "voice" } }),
      ),
    ).toBe("typed");
    expect(
      saidIn(
        sampleIssue({
          text: "   ",
          audio: { key: "a", url: "u", mime: "audio/webm", transcript: "  voice  " },
          video: { key: "v", url: "u", mime: "video/webm", transcript: "video" },
        }),
      ),
    ).toBe("voice");
    expect(
      saidIn(
        sampleIssue({
          text: undefined,
          video: { key: "v", url: "u", mime: "video/webm", transcript: "  video  " },
        }),
      ),
    ).toBe("video");
    expect(saidIn(sampleIssue({ text: undefined }))).toBe("");
  });
});

describe("indent", () => {
  it("indents each line by two spaces and trims blank lines", () => {
    expect(indent("first\n\nsecond  ")).toEqual(["  first", "", "  second"]);
  });
});

describe("formatIssueLines", () => {
  it("supports MCP formatting options", () => {
    // 98 chars + space + more text so char 99 (index 98) is a space before the ellipsis
    const text = `${"a".repeat(98)} tail`;
    const issue = sampleIssue({
      text,
      session: { key: "s.gz", url: "https://files.test/s.gz" },
      screenshot: { key: "p.png", url: "https://files.test/p.png" },
    });
    const viewAll = "npx -y @tellfix/cli issue view i-42";
    const lines = formatIssueLines(issue, {
      steps: null,
      extraFields: [["Dashboard", "https://app.test/issues/i-42"]],
      formatCreated: (iso) => iso,
      fieldGap: " ",
      trimEllipsis: false,
      moreStepsSuffix: `more: \`${viewAll}\` saves them all`,
      unreadableReplayNote: `Steps: the session replay couldn't be read here; \`${viewAll}\` reads it on your machine.`,
      maxTrailLines: STEPS_SHOWN,
      linksHeading: "Files (links expire; get the report again for new ones):",
    });

    // Preserves trailing space before ellipsis when trimEllipsis is false
    expect(lines[0]).toBe(`${"a".repeat(98)} …`);
    // Single-space padding, raw ISO timestamp, and Dashboard row
    expect(lines).toContain("Created:   2026-11-30T14:05:12.000Z");
    expect(lines).toContain("Dashboard: https://app.test/issues/i-42");
    // Unreadable replay note shown when steps === null and session exists
    expect(lines).toContain(
      `Steps: the session replay couldn't be read here; \`${viewAll}\` reads it on your machine.`,
    );
    // MCP attachment heading and single-space padding
    expect(lines).toContain("Files (links expire; get the report again for new ones):");
    expect(lines).toContain("  Screenshot:     https://files.test/p.png");
    expect(lines).toContain("  Session replay: https://files.test/s.gz (gzipped rrweb events)");
  });

  it("supports CLI formatting options with saved files and link fallback", () => {
    const text = `${"a".repeat(98)} tail`;
    const issue = sampleIssue({
      text,
      screenshot: { key: "p.png", url: "https://files.test/p.png" },
    });

    const withSaved = formatIssueLines(issue, {
      formatCreated: when,
      fieldGap: "  ",
      trimEllipsis: true,
      moreStepsSuffix: "more in steps.txt",
      savedFiles: {
        dir: "/work/shop/.tellfix/issues/i-42",
        rows: [["Screenshot", "/work/shop/.tellfix/issues/i-42/screenshot.png"]],
      },
      linksHeading: "Attachments (links expire; run the command again for new ones):",
    });

    // Trims trailing space before ellipsis when trimEllipsis is true
    expect(withSaved[0]).toBe(`${"a".repeat(98)}…`);
    // Two-space padding and UTC timestamp
    expect(withSaved).toContain("Created:   2026-11-30 14:05 UTC");
    expect(withSaved).not.toContainEqual(expect.stringContaining("Dashboard:"));
    expect(withSaved).toContain("Files (saved in /work/shop/.tellfix/issues/i-42):");
    expect(withSaved).toContain("  Screenshot:  /work/shop/.tellfix/issues/i-42/screenshot.png");

    const withLinks = formatIssueLines(issue, {
      formatCreated: when,
      fieldGap: "  ",
      trimEllipsis: true,
      moreStepsSuffix: "more in steps.txt",
      savedFiles: null,
      linksHeading: "Attachments (links expire; run the command again for new ones):",
    });
    expect(withLinks).toContain("Attachments (links expire; run the command again for new ones):");
    expect(withLinks).toContain("  Screenshot:  https://files.test/p.png");
  });

  it("uses the configured overflow hint when replay steps exceed STEPS_SHOWN", () => {
    const steps: Step[] = Array.from({ length: STEPS_SHOWN + 5 }, (_, i) => ({
      at: i * 1_000,
      text: `clicked item ${i}`,
    }));
    const issue = sampleIssue();

    const cliLines = formatIssueLines(issue, {
      steps,
      moreStepsSuffix: "more in steps.txt",
      linksHeading: "Attachments:",
    });
    expect(cliLines).toContain("  ... 5 more in steps.txt");

    const mcpLines = formatIssueLines(issue, {
      steps,
      moreStepsSuffix: "more: `npx -y @tellfix/cli issue view i-42` saves them all",
      linksHeading: "Files:",
    });
    expect(mcpLines).toContain("  ... 5 more: `npx -y @tellfix/cli issue view i-42` saves them all");
  });

  it("caps standalone trails only when maxTrailLines is set", () => {
    const requests = Array.from({ length: STEPS_SHOWN + 3 }, (_, i) => ({
      at: 1_000 + i * 1_000,
      method: "GET",
      url: `https://shop.test/api/item/${i}`,
      status: 200,
      ms: 10,
    }));
    const issue = sampleIssue({
      metadata: { ...sampleIssue().metadata, requests },
    });

    const capped = formatIssueLines(issue, {
      moreStepsSuffix: "more",
      maxTrailLines: STEPS_SHOWN,
      linksHeading: "Files:",
    });
    expect(capped).toContain("  ... 3 earlier");
    expect(capped.some((line) => line.includes("/api/item/0"))).toBe(false);
    expect(capped.some((line) => line.includes("/api/item/3"))).toBe(true);
    expect(capped.some((line) => line.includes(`/api/item/${STEPS_SHOWN + 2}`))).toBe(true);

    const uncapped = formatIssueLines(issue, {
      moreStepsSuffix: "more",
      linksHeading: "Attachments:",
    });
    expect(uncapped.some((line) => line.includes("earlier"))).toBe(false);
    expect(uncapped.some((line) => line.includes("/api/item/0"))).toBe(true);
    expect(uncapped.some((line) => line.includes(`/api/item/${STEPS_SHOWN + 2}`))).toBe(true);
  });

  it("includes Comment on, For agent, and Quoted from the page when present", () => {
    const issue = sampleIssue({
      metadata: {
        ...sampleIssue().metadata,
        forAgent: true,
        comment: {
          element: "button.pay",
          quote: "Pay now\n$42.00",
        },
      },
    });

    const lines = formatIssueLines(issue, {
      moreStepsSuffix: "more",
      linksHeading: "Attachments:",
    });
    expect(lines).toContain("Comment on:  button.pay");
    expect(lines).toContain("For agent:   yes, the user sent this for a coding agent");
    const quoteIdx = lines.indexOf("Quoted from the page:");
    expect(quoteIdx).toBeGreaterThan(-1);
    expect(lines.slice(quoteIdx + 1, quoteIdx + 3)).toEqual(["  Pay now", "  $42.00"]);
    expect(lines.indexOf("Text:")).toBeGreaterThan(quoteIdx);
  });
});
