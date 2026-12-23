import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { api, AuthRedirectError } from "../lib/api";
import { CsvImportWizard, type CsvImportWizardProps } from "./CsvImportWizard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  // jsdom has no layout; Radix Select scrolls the chosen option into view on open.
  Element.prototype.scrollIntoView = () => {};
});

const roots: Root[] = [];
afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

async function renderWizard(props: Partial<CsvImportWizardProps> = {}) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  const onImported = props.onImported ?? vi.fn();
  // A data router, as in the app: leaving mid-import is held by a blocker.
  const router = createMemoryRouter([
    { path: "/", element: <CsvImportWizard projectId="p1" admin {...props} onImported={onImported} /> },
    { path: "/elsewhere", element: <p>Elsewhere</p> },
  ]);
  await act(async () => root.render(<RouterProvider router={router} />));
  return { host, root, onImported, router };
}

function makeCsvFile(name: string, content: string | Uint8Array<ArrayBuffer>): File {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const file = new File([bytes], name, { type: "text/csv" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer });
  return file;
}

async function uploadCsv(host: HTMLElement, name: string, content: string | Uint8Array<ArrayBuffer>) {
  const input = host.querySelector<HTMLInputElement>('input[type="file"]');
  expect(input).toBeTruthy();
  const file = makeCsvFile(name, content);
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => {
    input?.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
    await Promise.resolve();
  });
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
}

function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function pickSelectOption(host: HTMLElement, ariaLabel: string, optionLabel: string) {
  const trigger = host.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${ariaLabel}"]`);
  expect(trigger).toBeTruthy();
  act(() => {
    trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  const option = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === optionLabel);
  expect(option).toBeTruthy();
  act(() => {
    option?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

describe("CsvImportWizard", () => {
  it("shows a read-only explanation with no file upload control for non-admin members", async () => {
    const { host } = await renderWizard({ admin: false });
    expect(host.textContent).toContain("Only team admins can run bulk CSV imports");
    expect(host.querySelector('input[type="file"]')).toBeNull();
  });

  it("detects BugHerd exports, previews row problems before any network call, and imports with deliver off by default", async () => {
    const importSpy = vi.spyOn(api, "importIssues").mockResolvedValue({
      created: 1,
      skipped: 1,
      failed: 0,
      results: [
        { index: 0, source: "bugherd", originalId: "101", status: "created", id: "iss-1" },
        { index: 1, source: "bugherd", originalId: "102", status: "skipped", id: "iss-2" },
      ],
    });

    const csv = [
      "Local Task ID,Description,Status,Priority,Requester,Site",
      "101,Logo is blurry,To Do,Critical,Ada,Acme Shop",
      "102,Checkout broken,In Progress,Medium,Grace,Acme Shop",
      ",Missing ID row,To Do,Low,Ada,Acme Shop",
      "103,,To Do,Low,Ada,Acme Shop",
    ].join("\n");

    const { host, onImported } = await renderWizard();
    await uploadCsv(host, "bugherd-tasks.csv", csv);

    expect(host.textContent).toContain("Detected BugHerd export");
    expect(importSpy).not.toHaveBeenCalled();

    // Step 2: Map columns
    await act(async () => buttonByText(host, "Map columns")?.click());
    expect(host.textContent).toContain("Kept as extra details (1):");
    expect(host.textContent).toContain("Site");

    // Step 3: Preview (still no network call)
    await act(async () => buttonByText(host, "Preview import")?.click());
    expect(importSpy).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Row 4: no id");
    expect(host.textContent).toContain("Row 5: 103: no title or description");
    const deliverCheckbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(deliverCheckbox?.checked).toBe(false);

    // Step 4: Execute import
    await act(async () => {
      buttonByText(host, "Import 2 reports")?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(importSpy).toHaveBeenCalledTimes(1);
    const [projectId, payload] = importSpy.mock.calls[0] ?? [];
    expect(projectId).toBe("p1");
    expect(payload?.deliver).toBeUndefined();
    expect(payload?.items).toHaveLength(2);
    expect(payload?.items[0]).toMatchObject({
      source: "bugherd",
      originalId: "101",
      text: "Logo is blurry",
      status: "open",
      priority: "urgent",
      fields: [{ label: "Site", value: "Acme Shop" }],
    });
    expect(host.textContent).toContain("Import complete");
    expect(onImported).toHaveBeenCalledExactlyOnceWith({ created: 1, features: 0 });
  });

  it("supports custom CSV column mapping overrides, skipping columns, and deliver opt-in", async () => {
    const importSpy = vi.spyOn(api, "importIssues").mockResolvedValue({
      created: 1,
      skipped: 0,
      failed: 0,
      results: [{ index: 0, source: "jira", originalId: "J-1", status: "created", id: "iss-j1" }],
    });

    const csv = "Ref,Heading,Team,InternalSecret\nJ-1,Login error,Payments,shh\n";
    const { host } = await renderWizard();
    await uploadCsv(host, "custom.csv", csv);

    expect(host.textContent).toContain("Custom CSV");
    const mapBtn = buttonByText(host, "Map columns");
    expect(mapBtn?.disabled).toBe(true);

    const sourceInput = host.querySelector<HTMLInputElement>("#csv-import-source");
    expect(sourceInput).toBeTruthy();
    await act(async () => {
      if (sourceInput) setInputValue(sourceInput, "Jira");
    });
    expect(buttonByText(host, "Map columns")?.disabled).toBe(false);

    await act(async () => buttonByText(host, "Map columns")?.click());

    // Without ID and Title/Description mapped, Preview is disabled
    expect(buttonByText(host, "Preview import")?.disabled).toBe(true);

    pickSelectOption(host, "Map column Ref", "ID (required)");
    pickSelectOption(host, "Map column Heading", "Title");
    pickSelectOption(host, "Map column InternalSecret", "Skip column");

    expect(host.textContent).toContain("Kept as extra details (1):");
    expect(host.textContent).toContain("Team");
    expect(host.textContent).toContain("Skipped (1): InternalSecret");
    expect(buttonByText(host, "Preview import")?.disabled).toBe(false);

    await act(async () => buttonByText(host, "Preview import")?.click());

    // Opt in to tracker delivery
    const deliverCheckbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
    await act(async () => {
      deliverCheckbox?.click();
    });
    expect(deliverCheckbox?.checked).toBe(true);

    await act(async () => {
      buttonByText(host, "Import 1 report")?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(importSpy).toHaveBeenCalledTimes(1);
    expect(importSpy.mock.calls[0]?.[1]).toEqual({
      deliver: true,
      items: [
        {
          source: "jira",
          originalId: "J-1",
          title: "Login error",
          kind: "bug",
          fields: [{ label: "Team", value: "Payments" }],
        },
      ],
    });
  });

  it("sends sequential 100-item batches and retries remaining batches after a network error without duplicating batch 1", async () => {
    const rows = [
      "Issue ID,Title,Website URL",
      ...Array.from({ length: 125 }, (_, i) => `MK-${i + 1},Issue ${i + 1},https://shop.test/p/${i + 1}`),
    ].join("\n");

    const importSpy = vi
      .spyOn(api, "importIssues")
      .mockResolvedValueOnce({
        created: 100,
        skipped: 0,
        failed: 0,
        results: Array.from({ length: 100 }, (_, i) => ({
          index: i,
          source: "markerio",
          originalId: `MK-${i + 1}`,
          status: "created" as const,
          id: `id-${i + 1}`,
        })),
      })
      .mockRejectedValueOnce(new Error("Connection reset"))
      .mockResolvedValueOnce({
        created: 24,
        skipped: 0,
        failed: 1,
        results: [
          ...Array.from({ length: 24 }, (_, i) => ({
            index: i,
            source: "markerio",
            originalId: `MK-${101 + i}`,
            status: "created" as const,
            id: `id-${101 + i}`,
          })),
          {
            index: 24,
            source: "markerio",
            originalId: "MK-125",
            status: "failed" as const,
            error: "title: too long",
          },
        ],
      });

    const { host } = await renderWizard();
    await uploadCsv(host, "marker-export.csv", rows);
    expect(host.textContent).toContain("Detected Marker.io export");

    await act(async () => buttonByText(host, "Map columns")?.click());
    await act(async () => buttonByText(host, "Preview import")?.click());
    await act(async () => {
      buttonByText(host, "Import 125 reports")?.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Batch 1 succeeded (100 items), Batch 2 failed (25 items)
    expect(importSpy).toHaveBeenCalledTimes(2);
    expect(importSpy.mock.calls[0]?.[1].items).toHaveLength(100);
    expect(importSpy.mock.calls[1]?.[1].items).toHaveLength(25);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Batch 2 of 2 failed: Connection reset");

    // Retry remaining sends only batch 2 (25 items)
    await act(async () => {
      buttonByText(host, "Retry remaining")?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(importSpy).toHaveBeenCalledTimes(3);
    expect(importSpy.mock.calls[2]?.[1].items).toHaveLength(25);
    expect(importSpy.mock.calls[2]?.[1].items[0]?.originalId).toBe("MK-101");
    expect(host.textContent).toContain("Import complete");
    expect(host.textContent).toContain("MK-125: title: too long");
  });

  const markerRows = (count: number) =>
    ["Issue ID,Title", ...Array.from({ length: count }, (_, i) => `MK-${i + 1},Issue ${i + 1}`)].join("\n");
  const allCreated = (items: ReadonlyArray<{ originalId: string }>) => ({
    created: items.length,
    skipped: 0,
    failed: 0,
    results: items.map(({ originalId }, index) => ({
      index,
      source: "markerio",
      originalId,
      status: "created" as const,
      id: `id-${originalId}`,
    })),
  });
  async function toPreview(host: HTMLElement) {
    await act(async () => buttonByText(host, "Map columns")?.click());
    await act(async () => buttonByText(host, "Preview import")?.click());
  }

  it("asks before leaving mid-import, aborts in-flight requests, skips remaining batches, and reports completed creations", async () => {
    const pending: Array<{
      items: ReadonlyArray<{ originalId: string }>;
      signal: AbortSignal | undefined;
      resolve: () => void;
    }> = [];
    const importSpy = vi.spyOn(api, "importIssues").mockImplementation(
      (_id, body, opts) =>
        new Promise((resolve, reject) => {
          const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
          if (opts?.signal?.aborted) {
            onAbort();
            return;
          }
          opts?.signal?.addEventListener("abort", onAbort, { once: true });
          pending.push({
            items: body.items,
            signal: opts?.signal,
            resolve: () => {
              opts?.signal?.removeEventListener("abort", onAbort);
              resolve(allCreated(body.items));
            },
          });
        }),
    );
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    const { host, router, onImported } = await renderWizard();
    await uploadCsv(host, "marker-export.csv", markerRows(600));
    await toPreview(host);
    await act(async () => buttonByText(host, "Import 600 reports")?.click());
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    expect(importSpy).toHaveBeenCalledTimes(4);

    await act(async () => router.navigate("/elsewhere"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Importing batch 1 of 6");

    // Batch 1 finishes (100 created), which dispatches batch 5 while batches 2-4 are still in flight.
    await act(async () => {
      pending[0]?.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(importSpy).toHaveBeenCalledTimes(5);

    // Leaving confirms and unmounts the wizard: in-flight batches 2-5 abort and batch 6 is never dispatched.
    await act(async () => {
      await router.navigate("/elsewhere");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.textContent).toBe("Elsewhere");
    expect(importSpy).toHaveBeenCalledTimes(5);
    for (const req of pending.slice(1)) {
      expect(req.signal?.aborted).toBe(true);
    }
    expect(onImported).toHaveBeenCalledExactlyOnceWith({ created: 100, features: 0 });
  });

  it("tells the page what a run added before it failed, then only what the retry adds", async () => {
    vi.spyOn(api, "importIssues")
      .mockImplementationOnce(async (_id, body) => allCreated(body.items))
      .mockRejectedValueOnce(new Error("Connection reset"))
      .mockImplementationOnce(async (_id, body) => allCreated(body.items));
    const { host, router, onImported } = await renderWizard();
    await uploadCsv(host, "marker-export.csv", markerRows(125));
    await toPreview(host);
    await act(async () => buttonByText(host, "Import 125 reports")?.click());
    expect(onImported).toHaveBeenLastCalledWith({ created: 100, features: 0 });
    await act(async () => buttonByText(host, "Retry remaining")?.click());
    expect(onImported).toHaveBeenLastCalledWith({ created: 25, features: 0 });
    expect(onImported).toHaveBeenCalledTimes(2);

    // Nothing runs any more, so nothing asks.
    const confirm = vi.spyOn(window, "confirm");
    await act(async () => router.navigate("/elsewhere"));
    expect(confirm).not.toHaveBeenCalled();
    expect(host.textContent).toBe("Elsewhere");
  });

  it("moves focus to each new step", async () => {
    const { host } = await renderWizard();
    await uploadCsv(host, "marker-export.csv", markerRows(1));
    await act(async () => buttonByText(host, "Map columns")?.click());
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Step 2 of 4: Map columns");
    await act(async () => buttonByText(host, "Preview import")?.click());
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Step 3 of 4: Preview");
  });

  it("says in the preview how many rows repeat an ID", async () => {
    const { host } = await renderWizard();
    await uploadCsv(host, "marker-export.csv", "Issue ID,Title\nA,One\nA,Again\nB,Two\n");
    await toPreview(host);
    expect(host.textContent).toContain("1 row repeats an ID used earlier in the file and will be skipped.");
  });

  it("notices in the preview when statuses or dates couldn't be read and are kept as extra details", async () => {
    const { host } = await renderWizard();
    await uploadCsv(
      host,
      "marker-export.csv",
      [
        "Issue ID,Title,Status,Created At",
        "MK-1,Known,Open,2025-03-04",
        "MK-2,Mystery status,Waiting on customer,05/03/2025",
        "MK-3,Bad date,Done,06/03/2025",
      ].join("\n"),
    );
    await toPreview(host);
    expect(host.textContent).toContain("1 row has a status Tellfix doesn't recognize");
    expect(host.textContent).toContain("2 rows have a date Tellfix can't read");
  });

  it("reads a CSV saved by Excel on Windows, and explains one without commas", async () => {
    const { host } = await renderWizard();
    // "Café" in Windows-1252, where é is one byte that UTF-8 doesn't allow there
    await uploadCsv(
      host,
      "excel.csv",
      Uint8Array.from([..."Issue ID,Title\nA,Caf\u00e9\n"].map((c) => c.charCodeAt(0))),
    );
    await toPreview(host);
    expect(host.textContent).toContain("Café");

    const other = await renderWizard();
    await uploadCsv(other.host, "semicolons.csv", "Issue ID;Title\nA;One\n");
    expect(other.host.querySelector('[role="alert"]')?.textContent).toContain("semicolons or tabs");
    expect(buttonByText(other.host, "Map columns")?.disabled).toBe(true);
  });

  it("caps in-flight requests at 4 for a 5,000-row import when deliver is false", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const importSpy = vi.spyOn(api, "importIssues").mockImplementation(async (_id, body) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return allCreated(body.items);
    });

    let finishImport = () => {};
    const finished = new Promise<void>((resolve) => {
      finishImport = resolve;
    });
    const { host, onImported } = await renderWizard({
      onRunningChange: (running) => {
        if (!running) finishImport();
      },
    });
    await uploadCsv(host, "marker-5000.csv", markerRows(5000));
    await toPreview(host);

    await act(async () => {
      buttonByText(host, "Import 5000 reports")?.click();
      await finished;
    });

    expect(importSpy).toHaveBeenCalledTimes(50);
    expect(maxInFlight).toBe(4);
    expect(host.textContent).toContain("Sent in batches of up to 100 reports (50 of 50 batches completed).");
    expect(host.textContent).not.toContain("sequential batches");
    expect(onImported).toHaveBeenCalledExactlyOnceWith({ created: 5000, features: 0 });
  });

  it("limits concurrency to 1 when deliver is enabled", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const importSpy = vi.spyOn(api, "importIssues").mockImplementation(async (_id, body) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight -= 1;
      return allCreated(body.items);
    });

    let finishImport = () => {};
    const finished = new Promise<void>((resolve) => {
      finishImport = resolve;
    });
    const { host, onImported } = await renderWizard({
      onRunningChange: (running) => {
        if (!running) finishImport();
      },
    });
    await uploadCsv(host, "marker-deliver.csv", markerRows(500));
    await toPreview(host);

    const deliverCheckbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
    await act(async () => {
      deliverCheckbox?.click();
    });
    expect(deliverCheckbox?.checked).toBe(true);

    await act(async () => {
      buttonByText(host, "Import 500 reports")?.click();
      await finished;
    });

    expect(importSpy).toHaveBeenCalledTimes(5);
    expect(maxInFlight).toBe(1);
    for (const call of importSpy.mock.calls) {
      expect(call[1].deliver).toBe(true);
    }
    expect(onImported).toHaveBeenCalledExactlyOnceWith({ created: 500, features: 0 });
  });

  it("retries only failed and unstarted batches (2, 4, and 5) when batch 2 of 5 fails while batches 1 and 3 succeed", async () => {
    const firstRunDeferred: Array<{
      firstId: string;
      resolve: () => void;
      reject: (err: Error) => void;
    }> = [];
    let retryPhase = false;
    const retriedFirstIds: string[] = [];

    const importSpy = vi.spyOn(api, "importIssues").mockImplementation((_id, body) => {
      const firstId = body.items[0]?.originalId ?? "";
      if (retryPhase) {
        retriedFirstIds.push(firstId);
        return Promise.resolve(allCreated(body.items));
      }
      return new Promise((resolve, reject) => {
        firstRunDeferred.push({
          firstId,
          resolve: () => resolve(allCreated(body.items)),
          reject,
        });
      });
    });

    const { host, onImported } = await renderWizard();
    await uploadCsv(host, "marker-500.csv", markerRows(500));
    await toPreview(host);

    await act(async () => {
      buttonByText(host, "Import 500 reports")?.click();
    });

    // Batches 1, 2, 3, 4 are in flight; batch 5 is still queued.
    expect(importSpy).toHaveBeenCalledTimes(4);
    expect(firstRunDeferred.map((d) => d.firstId)).toEqual(["MK-1", "MK-101", "MK-201", "MK-301"]);

    // Batch 2 fails first (halts dispatching batch 5), batches 1 & 3 succeed, batch 4 also fails.
    await act(async () => {
      firstRunDeferred[1]?.reject(new Error("Connection reset"));
      firstRunDeferred[0]?.resolve();
      firstRunDeferred[2]?.resolve();
      firstRunDeferred[3]?.reject(new Error("Gateway timeout"));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Batch 5 was never dispatched during run 1.
    expect(importSpy).toHaveBeenCalledTimes(4);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Batch 2 of 5 failed: Connection reset");
    expect(onImported).toHaveBeenLastCalledWith({ created: 200, features: 0 });

    // Retry remaining should send ONLY batches 2 (MK-101), 4 (MK-301), and 5 (MK-401).
    retryPhase = true;
    await act(async () => {
      buttonByText(host, "Retry remaining")?.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(retriedFirstIds).toEqual(["MK-101", "MK-301", "MK-401"]);
    expect(importSpy).toHaveBeenCalledTimes(7);
    expect(host.textContent).toContain("Import complete");
    expect(onImported).toHaveBeenLastCalledWith({ created: 300, features: 0 });
    expect(onImported).toHaveBeenCalledTimes(2);
  });

  it("renders server-side failed rows in ascending CSV row order even when later batches resolve first", async () => {
    const deferred: Array<{ resolve: () => void }> = [];

    vi.spyOn(api, "importIssues").mockImplementation((_id, body) => {
      const batchNumber = deferred.length + 1;
      const failLocalIndex = 49;
      return new Promise((resolve) => {
        deferred.push({
          resolve: () =>
            resolve({
              created: body.items.length - 1,
              skipped: 0,
              failed: 1,
              results: body.items.map(({ originalId }, index) =>
                index === failLocalIndex
                  ? {
                      index,
                      source: "markerio",
                      originalId,
                      status: "failed" as const,
                      error: `server error batch ${batchNumber}`,
                    }
                  : {
                      index,
                      source: "markerio",
                      originalId,
                      status: "created" as const,
                      id: `id-${originalId}`,
                    },
              ),
            }),
        });
      });
    });

    const { host } = await renderWizard();
    await uploadCsv(host, "marker-400.csv", markerRows(400));
    await toPreview(host);

    await act(async () => {
      buttonByText(host, "Import 400 reports")?.click();
    });
    expect(deferred).toHaveLength(4);

    // Resolve batches in reverse order: 4 -> 3 -> 2 -> 1
    await act(async () => {
      deferred[3]?.resolve();
      await Promise.resolve();
      deferred[2]?.resolve();
      await Promise.resolve();
      deferred[1]?.resolve();
      await Promise.resolve();
      deferred[0]?.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(host.textContent).toContain("Import complete");
    expect(host.textContent).toContain("Rows not imported (4)");
    const failedItems = [...host.querySelectorAll("ul li")].map((li) => li.textContent?.trim());
    expect(failedItems).toEqual([
      "MK-50: server error batch 1",
      "MK-150: server error batch 2",
      "MK-250: server error batch 3",
      "MK-350: server error batch 4",
    ]);
  });

  it("aborts in-flight requests and dispatches no new batches on auth redirect", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    let rejectFirst: ((err: Error) => void) | null = null;

    const importSpy = vi.spyOn(api, "importIssues").mockImplementation(
      (_id, _body, opts) =>
        new Promise((_resolve, reject) => {
          signals.push(opts?.signal);
          if (signals.length === 1) {
            rejectFirst = reject;
            return;
          }
          const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
          opts?.signal?.addEventListener("abort", onAbort, { once: true });
        }),
    );

    const { host, onImported } = await renderWizard();
    await uploadCsv(host, "marker-600.csv", markerRows(600));
    await toPreview(host);

    await act(async () => {
      buttonByText(host, "Import 600 reports")?.click();
    });
    expect(importSpy).toHaveBeenCalledTimes(4);

    await act(async () => {
      rejectFirst?.(new AuthRedirectError("Unauthorized"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(importSpy).toHaveBeenCalledTimes(4);
    for (const signal of signals) {
      expect(signal?.aborted).toBe(true);
    }
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(onImported).not.toHaveBeenCalled();
  });

  it("completes a multi-batch import at least 3x faster than sequential execution under fixed mock latency", async () => {
    const batchCount = 16;
    const latencyMs = 45;
    const sequentialBaselineMs = batchCount * latencyMs;

    vi.spyOn(api, "importIssues").mockImplementation(async (_id, body) => {
      await new Promise((resolve) => setTimeout(resolve, latencyMs));
      return allCreated(body.items);
    });

    let finishImport = () => {};
    const finished = new Promise<void>((resolve) => {
      finishImport = resolve;
    });
    const { host } = await renderWizard({
      onRunningChange: (running) => {
        if (!running) finishImport();
      },
    });
    await uploadCsv(host, "marker-bench.csv", markerRows(batchCount * 100));
    await toPreview(host);

    const start = performance.now();
    await act(async () => {
      buttonByText(host, `Import ${batchCount * 100} reports`)?.click();
      await finished;
    });
    const elapsedMs = performance.now() - start;

    expect(host.textContent).toContain("Import complete");
    expect(elapsedMs).toBeLessThan(sequentialBaselineMs / 3);
  });
});
