import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import * as importPkg from "@tellfix/import";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { api, AuthRedirectError } from "../lib/api";
import { ConfirmProvider } from "./ConfirmProvider";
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
    { path: "/projects/:projectId/features", element: <p>Feature requests page</p> },
    { path: "/elsewhere", element: <p>Elsewhere</p> },
  ]);
  await act(async () =>
    root.render(
      <ConfirmProvider>
        <RouterProvider router={router} />
      </ConfirmProvider>,
    ),
  );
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
    expect(host.textContent).toContain("Source name (required)");
    expect(host.textContent).toContain("Enter a short lowercase source name");
    const mapBtn = buttonByText(host, "Map columns");
    expect(mapBtn?.disabled).toBe(true);

    const sourceInput = host.querySelector<HTMLInputElement>("#csv-import-source");
    expect(sourceInput).toBeTruthy();
    expect(sourceInput?.required).toBe(true);
    await act(async () => {
      if (sourceInput) setInputValue(sourceInput, "Jira");
    });
    expect(host.textContent).not.toContain("Enter a short lowercase source name");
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
    [
      "Issue ID,Title,Created At",
      ...Array.from({ length: count }, (_, i) => `MK-${i + 1},Issue ${i + 1},2026-01-02`),
    ].join("\n");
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

  it("asks via ConfirmProvider before leaving mid-import, and stops after the batches it is on when confirmed", async () => {
    const answers: Array<() => void> = [];
    const importSpy = vi
      .spyOn(api, "importIssues")
      .mockImplementation((_id, body) => new Promise((resolve) => answers.push(() => resolve(allCreated(body.items)))));
    const nativeConfirm = vi.spyOn(window, "confirm");
    const { host, router, onImported } = await renderWizard();
    await uploadCsv(host, "marker-export.csv", markerRows(600));
    await toPreview(host);
    await act(async () => buttonByText(host, "Import 600 reports")?.click());
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    expect(importSpy).toHaveBeenCalledTimes(4);

    // First navigation attempt: opens shared ConfirmDialog; Escape cancels navigation.
    await act(async () => {
      void router.navigate("/elsewhere");
      await Promise.resolve();
    });
    expect(nativeConfirm).not.toHaveBeenCalled();
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain("Stop the import and leave?");
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await Promise.resolve();
    });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.textContent).toContain("Importing batch 1 of 6");

    // One batch done sends the next: 2 to 5 are on their way, 6 waits.
    await act(async () => answers[0]?.());
    expect(importSpy).toHaveBeenCalledTimes(5);

    // Second navigation attempt: clicking Stop and leave proceeds and halts after active batch.
    await act(async () => {
      void router.navigate("/elsewhere");
      await Promise.resolve();
    });
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain("Stop the import and leave?");
    await act(async () => {
      buttonByText(host, "Stop and leave")?.click();
      await Promise.resolve();
    });
    expect(host.textContent).toBe("Elsewhere");
    expect(onImported).not.toHaveBeenCalled();
    await act(async () => {
      for (const answer of answers) answer();
    });
    expect(importSpy).toHaveBeenCalledTimes(5);
    expect(onImported).toHaveBeenCalledExactlyOnceWith({ created: 500, features: 0 });
  });

  it("still leaves when the import finishes while the question is open", async () => {
    const answers: Array<() => void> = [];
    vi.spyOn(api, "importIssues").mockImplementation(
      (_id, body) => new Promise((resolve) => answers.push(() => resolve(allCreated(body.items)))),
    );
    const { host, router } = await renderWizard();
    await uploadCsv(host, "marker-export.csv", markerRows(1));
    await toPreview(host);
    await act(async () => buttonByText(host, "Import 1 report")?.click());
    await act(async () => {
      void router.navigate("/elsewhere");
      await Promise.resolve();
    });
    await act(async () => answers[0]?.());
    expect(host.textContent).toContain("Import complete");

    await act(async () => buttonByText(host, "Stop and leave")?.click());
    expect(host.textContent).toBe("Elsewhere");
  });

  it("stops cooperatively after active batches and resumes remaining batches without duplicating", async () => {
    const resolvers: Array<() => void> = [];
    const importSpy = vi.spyOn(api, "importIssues").mockImplementation(
      (_id, body) =>
        new Promise((resolve) => {
          resolvers.push(() => resolve(allCreated(body.items)));
        }),
    );
    const { host, onImported } = await renderWizard();
    await uploadCsv(host, "marker-export.csv", markerRows(600));
    await toPreview(host);
    await act(async () => buttonByText(host, "Import 600 reports")?.click());
    expect(importSpy).toHaveBeenCalledTimes(4);

    const stopBtn = buttonByText(host, "Stop import");
    expect(stopBtn).toBeTruthy();
    expect(stopBtn?.disabled).toBe(false);

    // Request stop while batches 1-4 are in flight (batches 5-6 queued)
    stopBtn?.focus();
    await act(async () => stopBtn?.click());
    const stoppingBtn = buttonByText(host, "Stopping after batch");
    expect(stoppingBtn).toBeTruthy();
    expect(stoppingBtn?.disabled).toBe(true);
    // The button that had the focus is disabled, then gone: the step keeps it.
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Step 4 of 4: Import");

    // Finish the 4 active batches: wizard halts before batches 5-6 and reports created items
    await act(async () => {
      while (resolvers.length > 0) resolvers.shift()?.();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(importSpy).toHaveBeenCalledTimes(4);
    expect(host.textContent).toContain("Import stopped");
    expect(host.textContent).toContain("Stopped after batch 4 of 6. 400 already imported reports are saved.");
    expect(onImported).toHaveBeenCalledExactlyOnceWith({ created: 400, features: 0 });
    expect(buttonByText(host, "Resume remaining")).toBeTruthy();
    expect(buttonByText(host, "Start over")).toBeTruthy();
    expect(buttonByText(host, "Import another file")).toBeUndefined();

    // Resume remaining sends batches 5 and 6 only
    await act(async () => buttonByText(host, "Resume remaining")?.click());
    expect(importSpy).toHaveBeenCalledTimes(6);
    expect(importSpy.mock.calls[4]?.[1].items[0]?.originalId).toBe("MK-401");
    expect(importSpy.mock.calls[5]?.[1].items[0]?.originalId).toBe("MK-501");

    await act(async () => {
      while (resolvers.length > 0) resolvers.shift()?.();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.textContent).toContain("Import complete");
    expect(onImported).toHaveBeenCalledTimes(2);
    expect(onImported).toHaveBeenLastCalledWith({ created: 200, features: 0 });
  });

  it("shows result-aware handoff links for feature-only and mixed imports when features are enabled", async () => {
    vi.spyOn(api, "importIssues").mockImplementation(async (_id, body) => ({
      created: body.items.length,
      skipped: 0,
      failed: 0,
      results: body.items.map((item, index) => ({
        index,
        source: item.source,
        originalId: item.originalId,
        status: "created" as const,
        id: `id-${item.originalId}`,
      })),
    }));

    // Feature-only import with featuresEnabled: primary action links to /projects/p1/features
    const featureCsv = [
      "Local Task ID,Description,Status,Type",
      "1,Dark mode,To Do,Feature",
      "2,Export to PDF,To Do,Feature",
    ].join("\n");
    const featureRun = await renderWizard({ featuresEnabled: true });
    await uploadCsv(featureRun.host, "features.csv", featureCsv);
    await toPreview(featureRun.host);
    await act(async () => {
      buttonByText(featureRun.host, "Import 2 reports")?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(featureRun.host.textContent).toContain("2 feature requests ready");
    const featuresLink = [...featureRun.host.querySelectorAll("a")].find((a) =>
      a.textContent?.includes("View feature requests"),
    );
    expect(featuresLink?.getAttribute("href")).toBe("/projects/p1/features");
    expect(buttonByText(featureRun.host, "View reports")).toBeUndefined();

    // Mixed import with featuresEnabled: shows both View reports and View feature requests
    const mixedCsv = [
      "Local Task ID,Description,Status,Type",
      "1,Login crash,To Do,Bug",
      "2,Dark mode,To Do,Feature",
    ].join("\n");
    const mixedRun = await renderWizard({ featuresEnabled: true });
    await uploadCsv(mixedRun.host, "mixed.csv", mixedCsv);
    await toPreview(mixedRun.host);
    await act(async () => {
      buttonByText(mixedRun.host, "Import 2 reports")?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    const links = [...mixedRun.host.querySelectorAll("a")];
    expect(
      links.some((a) => a.textContent?.includes("View reports") && a.getAttribute("href") === "/projects/p1?tab=all"),
    ).toBe(true);
    expect(
      links.some(
        (a) => a.textContent?.includes("View feature requests") && a.getAttribute("href") === "/projects/p1/features",
      ),
    ).toBe(true);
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

  it("sends a 5,000-row file at most four batches at a time", async () => {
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
    expect(onImported).toHaveBeenCalledExactlyOnceWith({ created: 5000, features: 0 });
  });

  const inFileOrder: Array<{ why: string; csv: string; deliver?: boolean }> = [
    { why: "reports go to the trackers", csv: markerRows(250), deliver: true },
    // The server keeps the row that reaches it first, and the preview promises that is the first in the file.
    { why: "an ID repeats", csv: `${markerRows(249)}\nMK-1,Same again,2026-01-02` },
    // The server dates it on arrival.
    { why: "a row has no date", csv: `${markerRows(249)}\nMK-250,Undated,` },
  ];
  it.each(inFileOrder)("sends one batch at a time, in file order, when $why", async ({ csv, deliver = false }) => {
    const answers: Array<() => void> = [];
    const importSpy = vi
      .spyOn(api, "importIssues")
      .mockImplementation((_id, body) => new Promise((resolve) => answers.push(() => resolve(allCreated(body.items)))));
    const { host } = await renderWizard();
    await uploadCsv(host, "marker-export.csv", csv);
    await toPreview(host);
    if (deliver) await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click());
    await act(async () => buttonByText(host, "Import 250 reports")?.click());

    for (const sent of [1, 2, 3]) {
      expect(importSpy).toHaveBeenCalledTimes(sent);
      await act(async () => answers[sent - 1]?.());
    }
    expect(importSpy.mock.calls.map(([, body]) => body.items[0]?.originalId)).toEqual(["MK-1", "MK-101", "MK-201"]);
    expect(importSpy.mock.calls.every(([, body]) => (body.deliver ?? false) === deliver)).toBe(true);
    expect(host.textContent).toContain("Import complete");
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

  it("sends no more batches once the session is gone, and still reports what went in", async () => {
    const requests: Array<{ answer: () => void; refuse: (err: Error) => void }> = [];
    const importSpy = vi.spyOn(api, "importIssues").mockImplementation(
      (_id, body) =>
        new Promise((resolve, reject) => {
          requests.push({ answer: () => resolve(allCreated(body.items)), refuse: reject });
        }),
    );
    const { host, onImported } = await renderWizard();
    await uploadCsv(host, "marker-600.csv", markerRows(600));
    await toPreview(host);
    await act(async () => buttonByText(host, "Import 600 reports")?.click());
    expect(requests).toHaveLength(4);

    await act(async () => {
      requests[0]?.refuse(new AuthRedirectError("Unauthorized"));
      requests[1]?.answer();
      requests[2]?.refuse(new AuthRedirectError("Unauthorized"));
      requests[3]?.refuse(new AuthRedirectError("Unauthorized"));
    });

    expect(importSpy).toHaveBeenCalledTimes(4);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(onImported).toHaveBeenCalledExactlyOnceWith({ created: 100, features: 0 });
  });

  it("exposes named ScrollRegion tab stops for overflowing preview and error containers, and omits them when content fits", async () => {
    const csv = [
      "Local Task ID,Description,Status,Priority",
      "101,Logo is blurry,To Do,Critical",
      ",Missing ID row,To Do,Low",
    ].join("\n");

    const run = async (overflowing: boolean) => {
      vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(300);
      vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(overflowing ? 600 : 300);
      vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(120);
      vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(overflowing ? 300 : 120);
      vi.spyOn(api, "importIssues").mockResolvedValue({
        created: 0,
        skipped: 0,
        failed: 1,
        results: [
          {
            index: 0,
            source: "bugherd",
            originalId: "101",
            status: "failed",
            error: "title: too long",
          },
        ],
      });

      const { host } = await renderWizard();
      await uploadCsv(host, "bugherd-tasks.csv", csv);
      await toPreview(host);

      const sampleRegion = host.querySelector("table")?.parentElement;
      const problemsList = host.querySelector("ul");
      const problemsRegion = problemsList?.parentElement;

      const attrState = (el: Element | null | undefined) => [
        el?.getAttribute("tabindex") ?? null,
        el?.getAttribute("role") ?? null,
        el?.getAttribute("aria-label") ?? null,
      ];

      expect(attrState(sampleRegion)).toEqual(overflowing ? ["0", "group", "Sample rows"] : [null, null, null]);
      expect(attrState(problemsRegion)).toEqual(
        overflowing ? ["0", "group", "Rows that cannot be imported"] : [null, null, null],
      );
      expect(problemsList?.getAttribute("role")).toBeNull();
      expect(problemsList?.getAttribute("tabindex")).toBeNull();

      await act(async () => {
        buttonByText(host, "Import 1 report")?.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      const failedList = host.querySelector("ul");
      const failedRegion = failedList?.parentElement;
      expect(attrState(failedRegion)).toEqual(overflowing ? ["0", "group", "Rows not imported"] : [null, null, null]);
      expect(failedList?.getAttribute("role")).toBeNull();
      expect(failedList?.getAttribute("tabindex")).toBeNull();

      vi.restoreAllMocks();
    };

    await run(true);
    await run(false);
  });

  it("defers csvRowsToImport until Step 3 and skips reparsing or rescanning items during Step 4 batch updates", async () => {
    const parseSpy = vi.spyOn(importPkg, "csvRowsToImport");
    const importSpy = vi.spyOn(api, "importIssues").mockImplementation(async (_id, body) => allCreated(body.items));

    const { host } = await renderWizard();
    await uploadCsv(host, "marker-250.csv", markerRows(250));
    expect(parseSpy).not.toHaveBeenCalled();

    // Step 1 source edits do not trigger parsing
    const sourceInput = host.querySelector<HTMLInputElement>("#csv-import-source");
    expect(sourceInput).toBeTruthy();
    await act(async () => {
      if (sourceInput) setInputValue(sourceInput, "markerio-a");
    });
    await act(async () => {
      if (sourceInput) setInputValue(sourceInput, "markerio");
    });
    expect(parseSpy).not.toHaveBeenCalled();

    // Step 2 mapping edits do not trigger parsing
    await act(async () => buttonByText(host, "Map columns")?.click());
    expect(parseSpy).not.toHaveBeenCalled();
    pickSelectOption(host, "Map column Created At", "Skip column");
    pickSelectOption(host, "Map column Created At", "Created at");
    expect(parseSpy).not.toHaveBeenCalled();

    // Entering Step 3 parses once
    await act(async () => buttonByText(host, "Preview import")?.click());
    expect(parseSpy).toHaveBeenCalledTimes(1);

    const parsedResult = parseSpy.mock.results[0];
    expect(parsedResult?.type).toBe("return");
    const parsedItems = parsedResult?.type === "return" ? (parsedResult.value as importPkg.ParsedFile).items : [];
    const someSpy = vi.spyOn(parsedItems, "some");

    // Step 3 -> Step 4 and multiple batch progress updates do not reparse or rescan items
    await act(async () => {
      buttonByText(host, "Import 250 reports")?.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(importSpy).toHaveBeenCalledTimes(3);
    expect(host.textContent).toContain("Import complete");
    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(someSpy).not.toHaveBeenCalled();
  });

  it("recomputes parsed rows after returning from Step 3 to Step 2 and editing mappings", async () => {
    const parseSpy = vi.spyOn(importPkg, "csvRowsToImport");
    const { host } = await renderWizard();
    await uploadCsv(host, "marker-export.csv", "Issue ID,Title,Notes\nMK-1,Initial title,Updated from notes\n");
    expect(parseSpy).not.toHaveBeenCalled();

    await toPreview(host);
    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Initial title");

    // Return to Step 2 and edit mappings without reparsing yet
    await act(async () => buttonByText(host, "Back to mapping")?.click());
    pickSelectOption(host, "Map column Notes", "Title");
    expect(parseSpy).toHaveBeenCalledTimes(1);

    // Re-entering Step 3 recomputes parsed with the updated mapping
    await act(async () => buttonByText(host, "Preview import")?.click());
    expect(parseSpy).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("Updated from notes");
  });
});
