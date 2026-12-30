import { describe, expect, it } from "vitest";

import type { IssueRecord } from "../store/types.ts";
import {
  compare,
  cosine,
  elementOf,
  embeddingInput,
  errorOf,
  findSimilar,
  fingerprint,
  pageOf,
  similarCounts,
  wordsOf,
} from "./similarity.ts";

let seq = 0;
function report(over: Partial<IssueRecord> & { url?: string; errors?: string[]; selector?: string } = {}): IssueRecord {
  const { url, errors, selector, ...rest } = over;
  return {
    id: `r${++seq}`,
    projectId: "p",
    createdAt: new Date(),
    status: "new",
    priority: "none",
    closeReason: null,
    statusChangedAt: null,
    duplicateOf: null,
    assigneeId: null,
    embedding: null,
    importSource: null,
    importId: null,
    kind: "bug",
    importance: null,
    featureId: null,
    text: null,
    screenshotKey: null,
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
    receiptEmailSentAt: null,
    resolutionEmailSentAt: null,
    metadata: {
      url: url ?? "https://app.example.com/billing",
      title: "Billing",
      viewport: { width: 1280, height: 800 },
      devicePixelRatio: 1,
      userAgent: "test",
      language: "en",
      timezone: "UTC",
      consoleErrors: errors ?? [],
      ...(selector && { selector }),
    },
    ...rest,
  };
}

describe("pageOf", () => {
  it("drops the query, the fragment and ids in the path", () => {
    expect(pageOf("https://App.example.com/orders/42?tab=1#x")).toBe("app.example.com/orders/:id");
    expect(pageOf("https://app.example.com/orders/43")).toBe("app.example.com/orders/:id");
    expect(pageOf("https://app.example.com/u/0b9f3c1e-7d1a-4c0e-9f43-0f3a2b1c4d5e/edit")).toBe(
      "app.example.com/u/:id/edit",
    );
  });

  it("keeps a hash router's route", () => {
    expect(pageOf("https://app.example.com/#/settings?x=1")).toBe("app.example.com/settings");
  });

  it("is null for an address that doesn't parse", () => {
    expect(pageOf("not a url")).toBeNull();
  });
});

describe("errorOf and elementOf", () => {
  it("makes two occurrences of one error the same", () => {
    expect(errorOf("TypeError: Cannot read 'total' of undefined at https://app.example.com/main.js:12:40")).toBe(
      errorOf("TypeError: Cannot read 'amount' of undefined at https://app.example.com/main.js:98:7"),
    );
  });

  it("tells different errors apart", () => {
    expect(errorOf("TypeError: x is not a function")).not.toBe(errorOf("RangeError: invalid date"));
  });

  it("ignores which row an element is in", () => {
    expect(elementOf("table > tr:nth-child(3) > td > button")).toBe(elementOf("table > tr:nth-child(4) > td > button"));
    expect(elementOf("  ")).toBeNull();
  });
});

describe("wordsOf", () => {
  it("keeps the words that carry meaning", () => {
    expect([...wordsOf("The invoices don't load, it's still spinning!")]).toEqual(["invoice", "load", "spinning"]);
  });
});

describe("compare", () => {
  it("finds the same error on the same page alike", () => {
    const a = report({ text: "Pay button does nothing", errors: ["TypeError: card is undefined at x.js:1:2"] });
    const b = report({ text: "can't pay", errors: ["TypeError: card is undefined at x.js:9:9"] });
    const result = compare(fingerprint(a), fingerprint(b));
    expect(result.score).toBeGreaterThanOrEqual(0.5);
    expect(result.reasons).toEqual(["same_page", "same_error"]);
  });

  it("finds the same complaint on the same page alike", () => {
    const a = report({ text: "The invoice list never loads, it keeps spinning" });
    const b = report({ text: "Invoice list keeps spinning and never loads" });
    expect(compare(fingerprint(a), fingerprint(b))).toEqual({ score: 0.7, reasons: ["same_page", "similar_text"] });
  });

  it("doesn't count a page, or words, alone", () => {
    const page = compare(
      fingerprint(report({ text: "logo is blurry" })),
      fingerprint(report({ text: "export fails" })),
    );
    expect(page.score).toBeLessThan(0.5);
    const words = compare(
      fingerprint(report({ text: "export to csv fails", url: "https://app.example.com/a" })),
      fingerprint(report({ text: "export to csv fails", url: "https://app.example.com/b" })),
    );
    expect(words.score).toBeLessThan(0.5);
  });

  it("never matches a bug with a feature request", () => {
    const a = report({ text: "export to csv" });
    const b = report({ text: "export to csv", kind: "feature" });
    expect(compare(fingerprint(a), fingerprint(b)).score).toBe(0);
  });

  it("reads meaning from embeddings when both have one", () => {
    const a = report({ text: "Checkout is broken", embedding: [1, 0.1, 0] });
    const b = report({ text: "I cannot complete my purchase", embedding: [0.98, 0.12, 0.01] });
    const result = compare(fingerprint(a), fingerprint(b));
    expect(result.reasons).toEqual(["same_page", "similar_meaning"]);
    expect(result.score).toBeGreaterThanOrEqual(0.5);
    // without them, the same two have nothing in common but the page
    const plain = compare(fingerprint({ ...a, embedding: null }), fingerprint({ ...b, embedding: null }));
    expect(plain.score).toBeLessThan(0.5);
  });

  it("falls back to heuristics for null, empty, zero, or mismatched-length embeddings", () => {
    const base = { text: "The invoice list never loads, it keeps spinning" };
    const peer = { text: "Invoice list keeps spinning and never loads" };
    const cases: Array<[number[] | null, number[] | null]> = [
      [null, [1, 0, 0]],
      [[], []],
      [
        [0, 0, 0],
        [1, 0, 0],
      ],
      [
        [1, 0],
        [1, 0, 0],
      ],
    ];
    for (const [embA, embB] of cases) {
      const a = report({ ...base, embedding: embA });
      const b = report({ ...peer, embedding: embB });
      expect(compare(fingerprint(a), fingerprint(b))).toEqual({
        score: 0.7,
        reasons: ["same_page", "similar_text"],
      });
    }
  });
});

describe("cosine", () => {
  it("is null for vectors that can't be compared", () => {
    expect(cosine([1, 2], [1, 2, 3])).toBeNull();
    expect(cosine(null, [1])).toBeNull();
    expect(cosine([0, 0], [1, 1])).toBeNull();
    expect(cosine([1, 0], [1, 0])).toBe(1);
  });
});

describe("findSimilar and similarCounts", () => {
  const target = report({ text: "Invoice list never loads", errors: ["Error: 500 from /api/invoices"] });
  const same = report({ text: "invoices page is slow", errors: ["Error: 503 from /api/invoices"] });
  const closer = report({ text: "The invoice list never loads", errors: ["Error: 500 from /api/invoices"] });
  const other = report({ text: "dark mode please", url: "https://app.example.com/settings" });
  const merged = report({ ...closer, id: "merged", duplicateOf: closer.id });

  function bruteForceSimilarCounts(rows: readonly IssueRecord[], candidates: readonly IssueRecord[]) {
    const pool = candidates.filter((row) => row.duplicateOf === null).map(fingerprint);
    const counts = new Map<string, number>();
    for (const row of rows) {
      if (row.status !== "new" && row.status !== "open" && row.status !== "in_progress") continue;
      const mark = fingerprint(row);
      let n = 0;
      for (const item of pool) if (compare(mark, item).score >= 0.5) n++;
      if (n > 0) counts.set(row.id, n);
    }
    return counts;
  }

  it("lists the alike, most alike first, without itself or merged reports", () => {
    const found = findSimilar(target, [target, same, closer, other, merged]);
    expect(found.map((m) => m.row.id)).toEqual([closer.id, same.id]);
    expect(found[0]?.score).toBeGreaterThan(found[1]?.score ?? 1);
  });

  it("counts for open reports only", () => {
    const resolved = { ...target, id: "done", status: "resolved" as const };
    const counts = similarCounts([target, other, resolved], [target, same, closer, other, merged]);
    expect(Object.fromEntries(counts)).toEqual({ [target.id]: 2 });
  });

  it("keeps the cosine rounding boundary for reports with the same error", () => {
    const a = report({ errors: ["Oops"], embedding: [1, 1] });
    const b = report({
      url: "https://app.example.com/settings",
      errors: ["Oops"],
      embedding: [7.066060555964672, -0.26606055596467115],
    });
    // A cosine of 0.68 gives 0.495 before rounding, just enough to count.
    expect(cosine(a.embedding, b.embedding)).toBe(0.68);
    expect(compare(fingerprint(a), fingerprint(b)).score).toBe(0.5);
    expect(similarCounts([a], [a, b]).get(a.id)).toBe(1);
  });

  it("uses the listed report when a transcript or embedding arrives between reads", () => {
    const a = report();
    const b = report({ text: "Checkout stuck", embedding: [1, 0] });
    for (const updated of [
      { ...a, audioTranscript: b.text },
      { ...a, embedding: b.embedding },
    ]) {
      // Only b sees the newer version of a in its candidates.
      expect(Object.fromEntries(similarCounts([a, b], [updated, b]))).toEqual({ [b.id]: 1 });
    }
  });

  it("matches brute-force compare on overlapping and non-overlapping rows and candidates", () => {
    const embA = [1, 0.05, 0, 0];
    const embB = [0.99, 0.08, 0.01, 0];
    const embC = [0, 1, 0, 0];
    const rows: IssueRecord[] = [
      report({ text: "Checkout is broken", embedding: embA, status: "open" }),
      report({ text: "Cannot finish purchase", embedding: embB, status: "in_progress" }),
      report({ text: "Billing page crashes", errors: ["TypeError: x"], embedding: embC, status: "new" }),
      report({
        text: "Unrelated settings note",
        url: "https://app.example.com/settings",
        embedding: [],
        status: "open",
      }),
      report({ text: "Zero vector bug", embedding: [0, 0, 0, 0], status: "open" }),
      report({ text: "Mismatched vector bug", embedding: [1, 0], status: "open" }),
      report({ text: "Closed bug", embedding: embA, status: "closed" }),
    ];
    const extraCandidate = report({
      text: "Payment fails at checkout",
      embedding: embA,
      errors: ["TypeError: x"],
      status: "open",
    });
    const extraRow = report({
      text: "Checkout fails on submit",
      embedding: embB,
      status: "open",
    });
    const candidates = [...rows.slice(0, 5), extraCandidate];
    const listed = [...rows.slice(1), extraRow];

    expect(Object.fromEntries(similarCounts(listed, candidates))).toEqual(
      Object.fromEntries(bruteForceSimilarCounts(listed, candidates)),
    );
    expect(Object.fromEntries(similarCounts([extraRow], candidates))).toEqual(
      Object.fromEntries(bruteForceSimilarCounts([extraRow], candidates)),
    );
    expect(Object.fromEntries(similarCounts(candidates, candidates))).toEqual(
      Object.fromEntries(bruteForceSimilarCounts(candidates, candidates)),
    );
  });

  it("still counts open rows with duplicateOf !== null against the non-duplicate pool", () => {
    const openDuplicate = report({
      text: "Invoice list never loads",
      errors: ["Error: 500 from /api/invoices"],
      status: "open",
      duplicateOf: target.id,
    });
    const candidates = [target, same, closer, other, openDuplicate];
    const rows = [target, openDuplicate, other];

    const counts = similarCounts(rows, candidates);
    expect(Object.fromEntries(counts)).toEqual(Object.fromEntries(bruteForceSimilarCounts(rows, candidates)));
    // openDuplicate is excluded from pool, so target doesn't count it, while openDuplicate counts target, same, and closer
    expect(counts.get(target.id)).toBe(2);
    expect(counts.get(openDuplicate.id)).toBe(3);
  });
});

describe("embeddingInput", () => {
  it("embeds what the report says, with the page title", () => {
    expect(embeddingInput(report({ text: "broken" }))).toBe("Billing\nbroken");
    expect(embeddingInput(report({ audioTranscript: "it broke" }))).toBe("Billing\nit broke");
    expect(embeddingInput(report())).toBeNull();
  });
});
