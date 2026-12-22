import { describe, expect, it } from "vitest";

import {
  chunkImportItems,
  csvRowsToImport,
  defaultColumnAssignments,
  IMPORT_BATCH_MAX,
  IMPORT_FIELDS_MAX,
  mapColumns,
  parseCsv,
  parseImportFile,
} from "./index.ts";

describe("mapColumns and column overrides", () => {
  it("applies user-supplied column overrides over automatic matches", () => {
    const headers = ["Ref", "Heading", "Notes", "State"];
    const auto = mapColumns(headers, "csv");
    expect(auto.has("id")).toBe(false);
    expect(auto.get("status")).toBe(3);

    const overridden = mapColumns(headers, "csv", { id: 0, title: 1, text: 2, status: null });
    expect(overridden.get("id")).toBe(0);
    expect(overridden.get("title")).toBe(1);
    expect(overridden.get("text")).toBe(2);
    expect(overridden.has("status")).toBe(false);
  });

  it("builds default assignments with matched targets and unmapped columns as details", () => {
    const headers = ["Issue ID", "Title", "Custom Plan", "Team"];
    expect(defaultColumnAssignments(headers, "markerio")).toEqual(["id", "title", "detail", "detail"]);
  });

  it("supports keeping unmapped columns as extra details or explicitly skipping them", () => {
    const rows = parseCsv("Ref,Heading,Owner,Secret\nR-1,Broken button,Ada,internal-only\n");
    const parsed = csvRowsToImport(rows, {
      format: "csv",
      source: "Jira",
      assignments: ["id", "title", "detail", "skip"],
    });
    expect(parsed.unmapped).toEqual(["Owner"]);
    expect(parsed.problems).toEqual([]);
    expect(parsed.items).toEqual([
      {
        source: "jira",
        originalId: "R-1",
        title: "Broken button",
        kind: "bug",
        fields: [{ label: "Owner", value: "Ada" }],
      },
    ]);
  });

  it("allows parseImportFile to accept custom columnOverrides", () => {
    const csv = "Ref,Heading\nX-1,Hello\n";
    const parsed = parseImportFile("custom.csv", csv, {
      from: "csv",
      source: "sheet",
      columnOverrides: { id: 0, title: 1 },
    });
    expect(parsed.items).toEqual([{ source: "sheet", originalId: "X-1", title: "Hello", kind: "bug" }]);
  });

  it("reports a row problem when extra details exceed IMPORT_FIELDS_MAX (50)", () => {
    const extraHeaders = Array.from({ length: IMPORT_FIELDS_MAX + 1 }, (_, i) => `Extra ${i + 1}`);
    const extraValues = extraHeaders.map((_, i) => `val-${i + 1}`);
    const rows = [
      ["ID", "Title", ...extraHeaders],
      ["1", "Too many columns", ...extraValues],
    ];
    const parsed = csvRowsToImport(rows, { format: "csv", source: "sheet" });
    expect(parsed.items).toEqual([]);
    expect(parsed.problems).toHaveLength(1);
    expect(parsed.problems[0]?.row).toBe(2);
    expect(parsed.problems[0]?.error).toContain(String(IMPORT_FIELDS_MAX));
  });
});

describe("rows the server would refuse", () => {
  const read = (cells: Record<string, string>) =>
    csvRowsToImport([Object.keys(cells), Object.values(cells)], { format: "csv", source: "sheet" });

  it("reports values over the server's limits by row, and takes ones just at them", () => {
    const atLimit = { ID: "1", Title: "t".repeat(500), Description: "d".repeat(20_000), Plan: "p".repeat(2000) };
    expect(read(atLimit).problems).toEqual([]);
    expect(read(atLimit).items).toHaveLength(1);

    const over = read({ ID: "1", Title: "t".repeat(501), Description: "d".repeat(20_001), Plan: "p".repeat(2001) });
    expect(over.items).toEqual([]);
    expect(over.problems).toEqual([
      {
        row: 2,
        error: "1: title exceeds 500 characters; description exceeds 20000 characters; Plan exceeds 2000 characters",
      },
    ]);
  });

  it("counts valid rows whose status or date couldn't be read, without counting rejected rows", () => {
    const rows = [
      ["ID", "Title", "Status", "Created At"],
      ["1", "Known values", "To Do", "2025-03-04"],
      ["2", "Unknown status and date", "Waiting on client", "05/03/2025"],
      ["3", "Unknown date only", "Done", "not-a-date"],
      ["", "Rejected row", "Bogus status", "05/03/2025"],
    ];
    const parsed = csvRowsToImport(rows, { format: "csv", source: "sheet" });
    expect(parsed.items).toHaveLength(3);
    expect(parsed.problems).toHaveLength(1);
    expect(parsed.unrecognized).toEqual({ status: 1, date: 2 });
  });
});

describe("chunkImportItems", () => {
  it("splits items into sequential batches of at most IMPORT_BATCH_MAX", () => {
    const items = Array.from({ length: 250 }, (_, i) => ({
      source: "bugherd",
      originalId: String(i + 1),
      title: `Item ${i + 1}`,
    }));
    const batches = chunkImportItems(items);
    expect(batches).toHaveLength(3);
    expect(batches[0]).toHaveLength(IMPORT_BATCH_MAX);
    expect(batches[1]).toHaveLength(IMPORT_BATCH_MAX);
    expect(batches[2]).toHaveLength(50);
    expect(batches.flat().map((item) => item.originalId)).toEqual(items.map((item) => item.originalId));
  });

  it("splits batches when serialized payload size would exceed maxBytes", () => {
    const items = Array.from({ length: 5 }, (_, i) => ({
      source: "csv",
      originalId: String(i + 1),
      text: "a".repeat(200),
    }));
    const batches = chunkImportItems(items, { maxItems: 100, maxBytes: 600 });
    expect(batches.length).toBeGreaterThan(1);
    expect(batches.flat()).toHaveLength(5);
  });

  it("returns an empty array for empty input", () => {
    expect(chunkImportItems([])).toEqual([]);
  });
});
