import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useBlocker } from "react-router";
import { ArrowLeft, ArrowRight, CircleAlert, CircleCheck, FileSpreadsheet, RotateCcw, Upload } from "lucide-react";
import {
  chunkImportItems,
  csvRowsToImport,
  defaultColumnAssignments,
  detectCsv,
  IMPORT_BATCH_MAX,
  IMPORT_FIELDS_MAX,
  ImportFileError,
  parseCsv,
  SOURCE_NAME_RE,
  type ColumnAssignment,
  type ImportTarget,
  type ParsedFile,
  type Problem,
} from "@tellfix/import";
import type { ImportOutcome } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { cn } from "../lib/utils";
import { useConfirm } from "./confirm-context";
import { ScrollRegion } from "./ScrollRegion";
import { Button } from "./ui/button";
import { FormField } from "./ui/form-field";
import { Input } from "./ui/input";
import { useLiveAnnouncer } from "./ui/live-announcer-context";
import { Select, type SelectOption } from "./ui/select";
import { StatusBanner } from "./ui/status-banner";

type CsvFormat = "bugherd" | "markerio" | "csv";
type WizardStep = 1 | 2 | 3 | 4;
type FailedOutcome = Extract<ImportOutcome, { status: "failed" }>;

/** The most batches sent at once, when their order doesn't matter. */
const IMPORT_CONCURRENCY = 4;

const FORMAT_LABELS: Record<CsvFormat, string> = {
  bugherd: "BugHerd",
  markerio: "Marker.io",
  csv: "Custom CSV",
};

const FORMAT_OPTIONS: readonly SelectOption[] = [
  { value: "bugherd", label: "BugHerd" },
  { value: "markerio", label: "Marker.io" },
  { value: "csv", label: "Custom CSV" },
];

const TARGET_LABELS: Record<ImportTarget, string> = {
  id: "ID (required)",
  title: "Title",
  text: "Description",
  kind: "Type (bug / feature)",
  status: "Status",
  priority: "Priority",
  pageUrl: "Page URL",
  reporterName: "Reporter name",
  reporterEmail: "Reporter email",
  createdAt: "Created at",
  screenshotUrl: "Screenshot URL",
  attachmentUrls: "Attachment URLs",
  sourceUrl: "Original link",
  browser: "Browser",
  os: "Operating system",
};

const TARGET_OPTIONS: readonly SelectOption[] = [
  ...(Object.entries(TARGET_LABELS) as Array<[ImportTarget, string]>).map(([value, label]) => ({ value, label })),
  { value: "detail", label: "Keep as extra detail" },
  { value: "skip", label: "Skip column" },
];

const STEPS: ReadonlyArray<{ step: WizardStep; label: string }> = [
  { step: 1, label: "Upload" },
  { step: 2, label: "Map columns" },
  { step: 3, label: "Preview" },
  { step: 4, label: "Import" },
];

const SAMPLE_PREVIEW_LIMIT = 10;
const PROGRESS_ANNOUNCE_INTERVAL_MS = 3_000;
const PROGRESS_MILESTONE_STEP = 25;

/** The reports a run has just added, and how many of them are feature requests. */
interface CsvImported {
  created: number;
  features: number;
}

export interface CsvImportWizardProps {
  projectId: string;
  admin: boolean;
  /** Whether the Features module is enabled for this workspace. */
  featuresEnabled?: boolean;
  /** Called when a run stops, finished or not, if it added any report. */
  onImported?: (added: CsvImported) => void;
  onRunningChange?: (running: boolean) => void;
  /** Optional handler for the "View reports" button when embedded in onboarding. */
  onViewReports?: () => void;
}

function firstNonEmptyCell(body: readonly (readonly string[])[], colIndex: number): string {
  for (const row of body) {
    const value = (row[colIndex] ?? "").trim();
    if (value !== "") return value;
  }
  return "";
}

function countBy<T>(items: readonly T[], keyFn: (item: T) => string): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const k = keyFn(item);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts.entries()];
}

/** The file's text: UTF-8, or else what Excel on Windows saves a CSV in. */
async function readText(file: File): Promise<string> {
  const bytes = await file.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** Asks before leaving while an import runs: leaving stops it. The run can end
 *  while the question is open, so the guard stays until it is answered. */
function LeaveGuard({ running, onAsking }: { running: boolean; onAsking: (asking: boolean) => void }) {
  const blocker = useBlocker(running);
  const confirm = useConfirm();
  const blockerRef = useRef(blocker);
  const askingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    blockerRef.current = blocker;
  }, [blocker]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (blocker.state !== "blocked" || askingRef.current) return;
    askingRef.current = true;
    onAsking(true);
    void confirm({
      title: "Stop the import and leave?",
      description: "Reports already imported stay. To import the rest later, upload the same file again.",
      confirmLabel: "Stop and leave",
      cancelLabel: "Keep importing",
      tone: "neutral",
    }).then((leave) => {
      askingRef.current = false;
      if (!mountedRef.current) return;
      if (blockerRef.current.state === "blocked") {
        if (leave) blockerRef.current.proceed();
        else blockerRef.current.reset();
      }
      onAsking(false);
    });
  }, [blocker.state, confirm, onAsking]);

  useEffect(() => {
    if (!running) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [running]);
  return null;
}

export function CsvImportWizard({
  projectId,
  admin,
  featuresEnabled = false,
  onImported,
  onRunningChange,
  onViewReports,
}: CsvImportWizardProps) {
  const { announce } = useLiveAnnouncer();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [step, setStep] = useState<WizardStep>(1);
  const [dragging, setDragging] = useState(false);

  // Step 1 state
  const [fileName, setFileName] = useState<string | null>(null);
  const [rows, setRows] = useState<string[][] | null>(null);
  const [detectedFormat, setDetectedFormat] = useState<"bugherd" | "markerio" | null>(null);
  const [format, setFormat] = useState<CsvFormat>("csv");
  const [source, setSource] = useState("");
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Step 2 state
  const [assignments, setAssignments] = useState<ColumnAssignment[]>([]);

  // Step 3 state
  const [deliver, setDeliver] = useState(false);

  // Step 4 state
  const [running, setRunning] = useState(false);
  const [askingToLeave, setAskingToLeave] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [done, setDone] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [totalBatches, setTotalBatches] = useState(0);
  const [completedBatches, setCompletedBatches] = useState(0);
  const [processedItems, setProcessedItems] = useState(0);
  const [totalItems, setTotalItems] = useState(0);
  const [counts, setCounts] = useState({ created: 0, skipped: 0, bugs: 0, features: 0 });
  const [serverFailed, setServerFailed] = useState<FailedOutcome[]>([]);
  const [pendingBatchIndices, setPendingBatchIndices] = useState<number[]>([]);
  const [activeBatches, setActiveBatches] = useState<ReturnType<typeof chunkImportItems>>([]);
  const stopRequestedRef = useRef(false);

  const headers = useMemo(() => rows?.[0] ?? [], [rows]);
  const bodyRows = useMemo(() => (rows ? rows.slice(1) : []), [rows]);
  const columnSamples = useMemo(() => headers.map((_, idx) => firstNonEmptyCell(bodyRows, idx)), [headers, bodyRows]);

  const normalizedSource = source.trim().toLowerCase();
  const sourceValid = normalizedSource !== "" && SOURCE_NAME_RE.test(normalizedSource);

  const hasIdMapping = assignments.includes("id");
  const hasContentMapping = assignments.includes("title") || assignments.includes("text");
  const mappingValid = hasIdMapping && hasContentMapping;

  const extraDetailColumns = useMemo(
    () =>
      headers.flatMap((header, i) => {
        const trimmed = header.trim();
        return assignments[i] === "detail" && trimmed !== "" ? [trimmed] : [];
      }),
    [headers, assignments],
  );

  const skippedColumns = useMemo(
    () =>
      headers.flatMap((header, i) => {
        const trimmed = header.trim();
        return assignments[i] === "skip" && trimmed !== "" ? [trimmed] : [];
      }),
    [headers, assignments],
  );

  const needsParsed = step >= 3;

  const parsed: ParsedFile | null = useMemo(() => {
    if (!needsParsed || !rows || !mappingValid || !sourceValid) return null;
    try {
      return csvRowsToImport(rows, {
        format,
        source: normalizedSource,
        assignments,
      });
    } catch {
      return null;
    }
  }, [needsParsed, rows, mappingValid, sourceValid, format, normalizedSource, assignments]);

  // Rows with an id an earlier row has: the server skips all but the first.
  const repeatedIds = useMemo(
    () => (parsed ? parsed.items.length - new Set(parsed.items.map((item) => item.originalId)).size : 0),
    [parsed],
  );

  const hasMissingCreatedAt = useMemo(() => parsed?.items.some((item) => !item.createdAt) ?? false, [parsed]);

  // Sent one batch at a time, as the server goes by the order they reach it:
  // it keeps the first row with an id, dates rows without a date as they
  // arrive, and sends reports to the trackers batch by batch.
  const inOrder = deliver || repeatedIds > 0 || hasMissingCreatedAt;

  // A run outlives a render, so it calls the handler the parent gave last.
  const onImportedRef = useRef(onImported);
  useEffect(() => {
    onImportedRef.current = onImported;
  }, [onImported]);

  // Leaving the page stops a run after the batches it is on: the server
  // finishes those either way, so they are waited for and counted.
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);

  // The button that changed the step is gone with it: keep the keyboard here.
  const shownStep = useRef(step);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    panelRef.current?.focus();
  }, [step]);

  if (!admin) {
    return (
      <div className="rounded-xl bg-elevated px-4 py-3.5 text-sm text-default">
        Only team admins can run bulk CSV imports. Ask a team admin to import historical reports into this project.
      </div>
    );
  }

  function resetAll() {
    setStep(1);
    setFileName(null);
    setRows(null);
    setDetectedFormat(null);
    setFormat("csv");
    setSource("");
    setUploadError(null);
    setAssignments([]);
    setDeliver(false);
    setRunning(false);
    setStopping(false);
    setStopped(false);
    stopRequestedRef.current = false;
    setDone(false);
    setRunError(null);
    setTotalBatches(0);
    setCompletedBatches(0);
    setProcessedItems(0);
    setTotalItems(0);
    setCounts({ created: 0, skipped: 0, bugs: 0, features: 0 });
    setServerFailed([]);
    setPendingBatchIndices([]);
    setActiveBatches([]);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function loadFile(file: File) {
    setUploadError(null);
    try {
      const text = await readText(file);
      const parsedRows = parseCsv(text);
      const [headerRow, ...dataRows] = parsedRows;
      if (!headerRow || headerRow.length === 0) {
        setUploadError("The CSV file is empty.");
        setRows(null);
        setFileName(null);
        return;
      }
      if (headerRow.length === 1 && /[;\t]/.test(headerRow[0] ?? "")) {
        setUploadError(
          "This file separates its columns with semicolons or tabs. Export it with commas instead, then choose it again.",
        );
        setRows(null);
        setFileName(null);
        return;
      }
      if (dataRows.length === 0) {
        setUploadError("This CSV has a header row but no report rows.");
        setRows(null);
        setFileName(null);
        return;
      }
      const detected = detectCsv(headerRow);
      const nextFormat: CsvFormat = detected ?? "csv";
      setFileName(file.name);
      setRows(parsedRows);
      setDetectedFormat(detected);
      setFormat(nextFormat);
      setSource(detected ?? "");
      setAssignments(defaultColumnAssignments(headerRow, nextFormat));
      setDone(false);
      setStopped(false);
      setStopping(false);
      stopRequestedRef.current = false;
      setRunError(null);
      setCounts({ created: 0, skipped: 0, bugs: 0, features: 0 });
      setServerFailed([]);
      setPendingBatchIndices([]);
    } catch (err) {
      const message = err instanceof ImportFileError ? err.message : "Could not read this CSV file.";
      setUploadError(message);
      setRows(null);
      setFileName(null);
    }
  }

  function handleFormatChange(nextFormat: CsvFormat) {
    setFormat(nextFormat);
    if (nextFormat === "bugherd" || nextFormat === "markerio") {
      setSource(nextFormat);
    } else if (source === "bugherd" || source === "markerio") {
      setSource("");
    }
    if (headers.length > 0) {
      setAssignments(defaultColumnAssignments(headers, nextFormat));
    }
  }

  function handleAssignmentChange(colIndex: number, next: ColumnAssignment) {
    setAssignments((prev) =>
      prev.map((current, i) => {
        if (i === colIndex) return next;
        // Keep built-in Tellfix targets unique across columns: demote any prior holder to extra detail.
        if (next !== "detail" && next !== "skip" && current === next) return "detail";
        return current;
      }),
    );
  }

  function requestStop() {
    if (!running || stopRequestedRef.current) return;
    stopRequestedRef.current = true;
    setStopping(true);
    // The button is disabled, then goes away: keep the keyboard here.
    panelRef.current?.focus();
  }

  async function runBatches(
    batches: ReturnType<typeof chunkImportItems>,
    batchIndices: readonly number[],
    initialTotals: { created: number; skipped: number; serverFailed: number },
  ) {
    setRunning(true);
    setStopping(false);
    setStopped(false);
    stopRequestedRef.current = false;
    onRunningChange?.(true);
    setRunError(null);

    const added: CsvImported = { created: 0, features: 0 };
    const queue = [...batchIndices];
    const unsent = new Set(batchIndices);
    let redirected = false;
    const failures: Array<{ batchIndex: number; message: string }> = [];

    const totalBatchItems = batches.reduce((sum, batch) => sum + batch.length, 0);
    const pendingItems = batchIndices.reduce((sum, idx) => sum + (batches[idx]?.length ?? 0), 0);
    let completed = batches.length - batchIndices.length;
    let processed = totalBatchItems - pendingItems;
    let runCreated = initialTotals.created;
    let runSkipped = initialTotals.skipped;
    let runServerFailed = initialTotals.serverFailed;
    let lastAnnouncedAt = Date.now();
    let lastAnnouncedMilestone =
      totalBatchItems > 0 ? Math.floor((processed / totalBatchItems) * (100 / PROGRESS_MILESTONE_STEP)) : 0;

    announce(`Importing batch ${Math.min(completed + 1, batches.length)} of ${batches.length}…`, "polite");

    async function sendBatch(batchIndex: number) {
      const batch = batches[batchIndex] ?? [];
      const answer = await api.importIssues(projectId, { items: batch, ...(deliver && { deliver: true }) });
      unsent.delete(batchIndex);

      const offset = batches.slice(0, batchIndex).reduce((sum, earlier) => sum + earlier.length, 0);
      const failed: FailedOutcome[] = [];
      let created = 0;
      let batchBugs = 0;
      let batchFeatures = 0;
      for (const outcome of answer.results) {
        if (outcome.status === "failed") failed.push({ ...outcome, index: outcome.index + offset });
        if (outcome.status !== "created") continue;
        created += 1;
        if (batch[outcome.index]?.kind === "feature") {
          added.features += 1;
          batchFeatures += 1;
        } else {
          batchBugs += 1;
        }
      }
      added.created += created;
      const skipped = answer.results.length - created - failed.length;
      runCreated += created;
      runSkipped += skipped;
      runServerFailed += failed.length;
      completed += 1;
      processed += batch.length;

      setCounts((prev) => ({
        created: prev.created + created,
        skipped: prev.skipped + skipped,
        bugs: prev.bugs + batchBugs,
        features: prev.features + batchFeatures,
      }));
      // Batches finish in any order; the rows are listed in the file's.
      if (failed.length > 0) setServerFailed((prev) => [...prev, ...failed].sort((a, b) => a.index - b.index));
      setCompletedBatches((prev) => prev + 1);
      setProcessedItems((prev) => prev + batch.length);

      if (!left.current && !redirected && failures.length === 0 && completed < batches.length) {
        const now = Date.now();
        const pct = totalBatchItems > 0 ? Math.round((processed / totalBatchItems) * 100) : 0;
        const milestone = Math.floor(pct / PROGRESS_MILESTONE_STEP);
        if (milestone > lastAnnouncedMilestone || now - lastAnnouncedAt >= PROGRESS_ANNOUNCE_INTERVAL_MS) {
          lastAnnouncedAt = now;
          lastAnnouncedMilestone = milestone;
          announce(`Imported ${completed} of ${batches.length} batches (${pct}%).`, "polite");
        }
      }
    }

    async function worker() {
      while (!left.current && !redirected && !stopRequestedRef.current && failures.length === 0) {
        const batchIndex = queue.shift();
        if (batchIndex === undefined) return;
        try {
          await sendBatch(batchIndex);
        } catch (err) {
          if (isAuthRedirect(err)) redirected = true;
          else {
            const message = err instanceof Error ? err.message : "Network error while importing batch.";
            failures.push({ batchIndex, message });
          }
        }
      }
    }

    const atOnce = inOrder ? 1 : IMPORT_CONCURRENCY;
    await Promise.all(Array.from({ length: Math.min(atOnce, queue.length) }, worker));

    const wasStopRequested = stopRequestedRef.current;
    stopRequestedRef.current = false;
    setStopping(false);
    setRunning(false);
    onRunningChange?.(false);
    if (added.created > 0) onImportedRef.current?.(added);
    if (left.current || redirected) return;

    const remaining = [...unsent];
    setPendingBatchIndices(remaining);
    const [failure] = failures;
    if (failure) {
      setRunError(
        `Batch ${failure.batchIndex + 1} of ${batches.length} failed: ${failure.message}. Click Retry remaining to continue without duplicating already imported reports.`,
      );
    } else if (wasStopRequested && remaining.length > 0) {
      setStopped(true);
      announce(`Import stopped: ${completed} of ${batches.length} batches sent, ${runCreated} created.`, "polite");
    } else {
      const totalFailed = runServerFailed + (parsed?.problems.length ?? 0);
      setDone(true);
      announce(`Import complete: ${runCreated} created, ${runSkipped} skipped, ${totalFailed} failed.`, "polite");
    }
  }

  function startImport() {
    if (!parsed || parsed.items.length === 0) return;
    const batches = chunkImportItems(parsed.items);
    const allIndices = batches.map((_, i) => i);
    setStep(4);
    setActiveBatches(batches);
    setTotalBatches(batches.length);
    setCompletedBatches(0);
    setProcessedItems(0);
    setTotalItems(parsed.items.length);
    setCounts({ created: 0, skipped: 0, bugs: 0, features: 0 });
    setServerFailed([]);
    setPendingBatchIndices(allIndices);
    setStopped(false);
    setStopping(false);
    stopRequestedRef.current = false;
    setDone(false);
    setRunError(null);
    void runBatches(batches, allIndices, { created: 0, skipped: 0, serverFailed: 0 });
  }

  function retryRemaining() {
    if (running || activeBatches.length === 0 || pendingBatchIndices.length === 0) return;
    // The button goes away with the error: keep the keyboard here.
    panelRef.current?.focus();
    void runBatches(activeBatches, pendingBatchIndices, {
      created: counts.created,
      skipped: counts.skipped,
      serverFailed: serverFailed.length,
    });
  }

  const createdCount = counts.created;
  const createdBugs = counts.bugs;
  const createdFeatures = counts.features;
  const skippedCount = counts.skipped;
  const clientProblems: readonly Problem[] = parsed?.problems ?? [];
  const totalFailedCount = serverFailed.length + clientProblems.length;

  const progressPct = totalItems > 0 ? Math.round((processedItems / totalItems) * 100) : 0;

  return (
    <div className="space-y-5 rounded-xl bg-elevated p-5">
      {(running || askingToLeave) && <LeaveGuard running={running} onAsking={setAskingToLeave} />}
      {/* Stepper */}
      <ol aria-label="Import steps" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {STEPS.map((item) => {
          const active = step === item.step;
          const completed = step > item.step || (item.step === 4 && done);
          return (
            <li
              key={item.step}
              aria-current={active ? "step" : undefined}
              className={cn(
                "flex items-center gap-2 rounded-lg px-3 py-2 text-xs",
                active
                  ? "bg-background font-bold text-emphasis"
                  : completed
                    ? "bg-background/60 text-default"
                    : "text-muted",
              )}
            >
              <span
                className={cn(
                  "flex size-5 shrink-0 items-center justify-center rounded-md text-xs font-bold",
                  active
                    ? "bg-brand text-on-brand"
                    : completed
                      ? "bg-interactive-hover text-emphasis"
                      : "bg-background text-muted",
                )}
              >
                {item.step}
              </span>
              <span className="truncate" title={item.label}>
                {item.label}
              </span>
            </li>
          );
        })}
      </ol>

      <div
        ref={panelRef}
        role="group"
        aria-label={`Step ${step} of ${STEPS.length}: ${STEPS[step - 1]?.label}`}
        tabIndex={-1}
      >
        {/* Step 1: Upload */}
        {step === 1 && (
          <div className="space-y-4">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                const file = e.dataTransfer.files?.[0];
                if (file) void loadFile(file);
              }}
              className={cn(
                "flex flex-col items-center justify-center gap-3 rounded-xl px-6 py-8 text-center",
                dragging ? "bg-interactive-hover" : "bg-background",
              )}
            >
              <Upload aria-hidden className="size-6 text-muted" />
              <div className="space-y-1">
                <p className="text-sm font-bold text-emphasis">Drop a CSV export here, or choose a file</p>
                <p className="text-xs text-muted">
                  BugHerd and Marker.io exports are detected automatically. Parsed locally in your browser.
                </p>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                aria-label="Choose CSV file"
                className="sr-only"
                // reached through the button below
                tabIndex={-1}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  // so choosing the same file again, once corrected, counts as a change
                  e.target.value = "";
                  if (file) void loadFile(file);
                }}
              />
              <Button type="button" variant="secondary" size="sm" onClick={() => fileInputRef.current?.click()}>
                <FileSpreadsheet aria-hidden className="size-4" />
                {fileName ? "Choose a different file" : "Choose CSV file"}
              </Button>
            </div>

            {uploadError && <StatusBanner className="text-xs">{uploadError}</StatusBanner>}

            {rows && fileName && (
              <div className="space-y-4 rounded-xl bg-background p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-emphasis" title={fileName}>
                      {fileName}
                    </p>
                    <p className="text-xs text-muted">
                      {bodyRows.length} {bodyRows.length === 1 ? "row" : "rows"} · {headers.length}{" "}
                      {headers.length === 1 ? "column" : "columns"}
                    </p>
                  </div>
                  {detectedFormat ? (
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-elevated px-2.5 py-1 text-xs font-bold text-emphasis">
                      <CircleCheck aria-hidden className="size-3.5" />
                      Detected {FORMAT_LABELS[detectedFormat]} export
                    </span>
                  ) : (
                    <span className="inline-flex items-center rounded-lg bg-elevated px-2.5 py-1 text-xs text-muted">
                      Custom CSV
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <FormField label="Export format" id="csv-import-format">
                    {(control) => (
                      <Select
                        id={control.id}
                        aria-describedby={control["aria-describedby"]}
                        value={format}
                        onValueChange={(v) => handleFormatChange(v as CsvFormat)}
                        options={FORMAT_OPTIONS}
                        className="h-9 w-full rounded-lg bg-elevated px-3 text-sm text-emphasis focus-ring"
                      />
                    )}
                  </FormField>

                  <FormField
                    label={
                      <>
                        Source name <span className="text-muted">(required)</span>
                      </>
                    }
                    id="csv-import-source"
                    hint={
                      normalizedSource === ""
                        ? "Enter a short lowercase source name (for example, jira or spreadsheet) to enable Map columns."
                        : "Short lowercase tool name (e.g. bugherd, markerio, jira) used to deduplicate re-imports."
                    }
                    hintClassName={normalizedSource === "" ? "text-default" : undefined}
                    error={
                      source !== "" && !sourceValid
                        ? "Use lowercase letters, numbers, dots, hyphens, or underscores (max 40 chars)."
                        : undefined
                    }
                  >
                    {(control) => (
                      <Input
                        {...control}
                        required
                        value={source}
                        onChange={(e) => setSource(e.target.value)}
                        placeholder="e.g. jira"
                        maxLength={40}
                      />
                    )}
                  </FormField>
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <Button type="button" disabled={!rows || !sourceValid} onClick={() => setStep(2)}>
                Map columns
                <ArrowRight aria-hidden className="size-4" />
              </Button>
            </div>
          </div>
        )}

        {/* Step 2: Map columns */}
        {step === 2 && rows && (
          <div className="space-y-4">
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-emphasis">Match CSV columns to Tellfix fields</h3>
              <p className="text-xs text-muted">
                Map an ID column and at least a Title or Description column. Unmapped columns stay attached as extra
                report details unless you skip them.
              </p>
            </div>

            {!mappingValid && (
              <StatusBanner className="text-xs">
                {!hasIdMapping && !hasContentMapping
                  ? "Select an ID column and either a Title or Description column to continue."
                  : !hasIdMapping
                    ? "Select an ID column so re-importing the same file skips existing reports."
                    : "Select a Title or Description column so every report has content."}
              </StatusBanner>
            )}

            {extraDetailColumns.length > IMPORT_FIELDS_MAX && (
              <StatusBanner className="text-xs">
                {extraDetailColumns.length} columns are set as extra details, which exceeds the {IMPORT_FIELDS_MAX}
                -field limit per report. Skip unused columns to avoid row validation errors.
              </StatusBanner>
            )}

            <div className="rounded-xl bg-background p-2">
              <table className="w-full table-fixed text-left text-xs">
                <thead>
                  <tr className="text-muted">
                    <th className="px-3 py-2 font-bold">CSV column</th>
                    <th className="px-3 py-2 font-bold max-sm:hidden">Sample value</th>
                    <th className="px-3 py-2 font-bold">Tellfix field</th>
                  </tr>
                </thead>
                <tbody>
                  {headers.map((header, idx) => {
                    const displayHeader = header.trim() || `Column ${idx + 1}`;
                    const sample = columnSamples[idx] ?? "";
                    return (
                      <tr key={`${idx}-${displayHeader}`}>
                        <td className="break-words px-3 py-2 font-bold text-emphasis">
                          {displayHeader}
                          <span className="block truncate font-normal text-muted sm:hidden" title={sample || undefined}>
                            {sample}
                          </span>
                        </td>
                        <td className="truncate px-3 py-2 text-muted max-sm:hidden" title={sample || undefined}>
                          {sample || <span className="italic">empty</span>}
                        </td>
                        <td className="px-3 py-2">
                          <Select
                            aria-label={`Map column ${displayHeader}`}
                            value={assignments[idx] ?? "detail"}
                            onValueChange={(v) => handleAssignmentChange(idx, v as ColumnAssignment)}
                            options={TARGET_OPTIONS}
                            className="h-8 w-full rounded-lg bg-elevated px-2.5 text-xs text-emphasis focus-ring"
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="break-words rounded-xl bg-background px-4 py-3 text-xs">
              <p className="font-bold text-emphasis">Kept as extra details ({extraDetailColumns.length}):</p>
              {extraDetailColumns.length > 0 ? (
                <p className="mt-1 text-muted">{extraDetailColumns.join(", ")}</p>
              ) : (
                <p className="mt-1 text-muted">None. All columns are mapped or skipped.</p>
              )}
              {skippedColumns.length > 0 && (
                <p className="mt-2 text-muted">
                  Skipped ({skippedColumns.length}): {skippedColumns.join(", ")}
                </p>
              )}
            </div>

            <div className="flex items-center justify-between gap-2">
              <Button type="button" variant="secondary" onClick={() => setStep(1)}>
                <ArrowLeft aria-hidden className="size-4" />
                Back
              </Button>
              <Button type="button" disabled={!mappingValid} onClick={() => setStep(3)}>
                Preview import
                <ArrowRight aria-hidden className="size-4" />
              </Button>
            </div>
          </div>
        )}

        {/* Step 3: Preview */}
        {step === 3 && parsed && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl bg-background px-3.5 py-3">
                <p className="text-xs text-muted">Valid rows</p>
                <p className="mt-1 text-lg font-bold tabular-nums text-emphasis">{parsed.items.length}</p>
              </div>
              <div className="rounded-xl bg-background px-3.5 py-3">
                <p className="text-xs text-muted">Row problems</p>
                <p
                  className={cn(
                    "mt-1 text-lg font-bold tabular-nums",
                    parsed.problems.length > 0 ? "text-error" : "text-emphasis",
                  )}
                >
                  {parsed.problems.length}
                </p>
              </div>
              <div className="rounded-xl bg-background px-3.5 py-3">
                <p className="text-xs text-muted">By kind</p>
                <p className="mt-1 text-xs font-bold text-default">
                  {parsed.items.length > 0
                    ? countBy(parsed.items, (item) => item.kind ?? "bug")
                        .map(([k, n]) => `${n} ${k}`)
                        .join(", ")
                    : "None"}
                </p>
              </div>
              <div className="rounded-xl bg-background px-3.5 py-3">
                <p className="text-xs text-muted">By status</p>
                <p className="mt-1 text-xs font-bold text-default">
                  {parsed.items.length > 0
                    ? countBy(parsed.items, (item) => item.status ?? "new")
                        .map(([s, n]) => `${n} ${s.replace("_", " ")}`)
                        .join(", ")
                    : "None"}
                </p>
              </div>
            </div>

            {parsed.items.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-bold text-emphasis">
                  Sample rows ({Math.min(parsed.items.length, SAMPLE_PREVIEW_LIMIT)} of {parsed.items.length})
                </p>
                <ScrollRegion label="Sample rows" className="overflow-x-auto rounded-xl bg-background p-2">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="text-muted">
                        <th className="px-3 py-2 font-bold">ID</th>
                        <th className="px-3 py-2 font-bold">Kind</th>
                        <th className="px-3 py-2 font-bold">Status</th>
                        <th className="px-3 py-2 font-bold">Priority</th>
                        <th className="px-3 py-2 font-bold">Report</th>
                      </tr>
                    </thead>
                    <tbody>
                      {parsed.items.slice(0, SAMPLE_PREVIEW_LIMIT).map((item, idx) => (
                        <tr key={`${idx}:${item.originalId}`}>
                          <td className="whitespace-nowrap px-3 py-2 tabular-nums text-emphasis">{item.originalId}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-default">{item.kind ?? "bug"}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-default">
                            {(item.status ?? "new").replace("_", " ")}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 text-default">{item.priority ?? "none"}</td>
                          <td
                            className="max-w-[16rem] truncate px-3 py-2 text-default"
                            title={(item.title ?? item.text) || undefined}
                          >
                            {item.title ?? item.text ?? ""}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ScrollRegion>
              </div>
            )}

            {repeatedIds > 0 && (
              <p className="text-xs text-default">
                {repeatedIds} {repeatedIds === 1 ? "row repeats" : "rows repeat"} an ID used earlier in the file and
                will be skipped.
              </p>
            )}

            {parsed.unrecognized.status > 0 && (
              <p className="text-xs text-default">
                {parsed.unrecognized.status} {parsed.unrecognized.status === 1 ? "row has" : "rows have"} a status
                Tellfix doesn&apos;t recognize: imported as new, with the original kept as an extra detail.
              </p>
            )}

            {parsed.unrecognized.date > 0 && (
              <p className="text-xs text-default">
                {parsed.unrecognized.date} {parsed.unrecognized.date === 1 ? "row has" : "rows have"} a date Tellfix
                can&apos;t read (use YYYY-MM-DD): imported with today&apos;s date, with the original kept as an extra
                detail.
              </p>
            )}

            {parsed.problems.length > 0 && (
              <div className="space-y-2 rounded-xl bg-background p-4">
                <div className="flex items-center gap-2 text-xs font-bold text-error">
                  <CircleAlert aria-hidden className="size-4 shrink-0" />
                  <span>
                    {parsed.problems.length} {parsed.problems.length === 1 ? "row cannot" : "rows cannot"} be imported
                    (1-based spreadsheet row numbers)
                  </span>
                </div>
                <ScrollRegion
                  label="Rows that cannot be imported"
                  className="-mx-2 max-h-40 overflow-y-auto rounded-lg px-2"
                >
                  <ul className="space-y-1 text-xs text-default">
                    {parsed.problems.map((problem) => (
                      <li key={`${problem.row}:${problem.error}`}>
                        <span className="font-bold text-emphasis">Row {problem.row}:</span> {problem.error}
                      </li>
                    ))}
                  </ul>
                </ScrollRegion>
              </div>
            )}

            <label className="flex cursor-pointer items-start gap-2.5 rounded-xl bg-background px-4 py-3 text-xs">
              <input
                type="checkbox"
                checked={deliver}
                onChange={(e) => setDeliver(e.target.checked)}
                className="mt-0.5 size-4 rounded"
              />
              <span className="space-y-0.5">
                <span className="block font-bold text-emphasis">Send imported reports to connected destinations</span>
                <span className="block text-muted">
                  Off by default so importing a backlog does not flood connected trackers (GitHub, Linear, Jira, Slack,
                  or webhooks).
                </span>
              </span>
            </label>

            <div className="flex items-center justify-between gap-2">
              <Button type="button" variant="secondary" onClick={() => setStep(2)}>
                <ArrowLeft aria-hidden className="size-4" />
                Back to mapping
              </Button>
              <Button type="button" disabled={parsed.items.length === 0} onClick={startImport}>
                Import {parsed.items.length} {parsed.items.length === 1 ? "report" : "reports"}
              </Button>
            </div>
          </div>
        )}

        {/* Step 4: Execute & Summary */}
        {step === 4 && (
          <div className="space-y-4">
            <div className="space-y-3 rounded-xl bg-background p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-sm font-bold tabular-nums text-emphasis">
                  {running
                    ? `Importing batch ${Math.min(completedBatches + 1, totalBatches)} of ${totalBatches}…`
                    : done
                      ? "Import complete"
                      : stopped
                        ? "Import stopped"
                        : "Import paused"}
                </span>
                <span className="tabular-nums text-muted">
                  {processedItems} / {totalItems} reports ({progressPct}%)
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="Import progress"
                aria-valuenow={progressPct}
                aria-valuemin={0}
                aria-valuemax={100}
                className="h-2 w-full overflow-hidden rounded-lg bg-elevated"
              >
                <div className="h-full rounded-lg bg-brand" style={{ width: `${progressPct}%` }} />
              </div>
              {stopped && !running ? (
                <p className="text-xs tabular-nums text-muted">
                  Stopped after batch {completedBatches} of {totalBatches}.
                  {createdCount > 0
                    ? ` ${createdCount} already imported ${createdCount === 1 ? "report is" : "reports are"} saved.`
                    : ""}
                </p>
              ) : (
                totalBatches > 1 && (
                  <p className="text-xs tabular-nums text-muted">
                    Sent in batches of up to {IMPORT_BATCH_MAX} reports ({completedBatches} of {totalBatches} batches
                    completed).
                  </p>
                )
              )}
              {running && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button type="button" variant="secondary" size="sm" disabled={stopping} onClick={requestStop}>
                    {stopping ? "Stopping after batch" : "Stop import"}
                  </Button>
                </div>
              )}
              {stopped && !running && !done && !runError && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button type="button" size="sm" onClick={retryRemaining}>
                    Resume remaining
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={resetAll}>
                    Start over
                  </Button>
                </div>
              )}
            </div>

            {runError && (
              <div className="space-y-3">
                <StatusBanner className="text-xs">{runError}</StatusBanner>
                <div className="flex items-center gap-2">
                  <Button type="button" onClick={retryRemaining} disabled={running}>
                    <RotateCcw aria-hidden className="size-4" />
                    Retry remaining
                  </Button>
                  <Button type="button" variant="secondary" onClick={resetAll} disabled={running}>
                    Start over
                  </Button>
                </div>
              </div>
            )}

            {(done || processedItems > 0) && (
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-xl bg-background px-3.5 py-3">
                  <p className="text-xs text-muted">Created</p>
                  <p className="mt-1 text-lg font-bold tabular-nums text-emphasis">{createdCount}</p>
                </div>
                <div className="rounded-xl bg-background px-3.5 py-3">
                  <p className="text-xs text-muted">Skipped</p>
                  <p className="mt-1 text-lg font-bold tabular-nums text-emphasis">{skippedCount}</p>
                </div>
                <div className="rounded-xl bg-background px-3.5 py-3">
                  <p className="text-xs text-muted">Failed</p>
                  <p
                    className={cn(
                      "mt-1 text-lg font-bold tabular-nums",
                      totalFailedCount > 0 ? "text-error" : "text-emphasis",
                    )}
                  >
                    {totalFailedCount}
                  </p>
                </div>
              </div>
            )}

            {(done || (stopped && !running)) && totalFailedCount > 0 && (
              <div className="space-y-2 rounded-xl bg-background p-4">
                <p className="text-xs font-bold text-error">Rows not imported ({totalFailedCount})</p>
                <ScrollRegion label="Rows not imported" className="-mx-2 max-h-48 overflow-y-auto rounded-lg px-2">
                  <ul className="space-y-1 text-xs text-default">
                    {clientProblems.map((problem) => (
                      <li key={`client-${problem.row}-${problem.error}`}>
                        <span className="font-bold text-emphasis">Row {problem.row}:</span> {problem.error}
                      </li>
                    ))}
                    {serverFailed.map((item) => (
                      <li key={`server-${item.index}-${item.error}`}>
                        <span className="font-bold text-emphasis">{item.originalId ?? `#${item.index + 1}`}:</span>{" "}
                        {item.error}
                      </li>
                    ))}
                  </ul>
                </ScrollRegion>
              </div>
            )}

            {(done || (stopped && createdCount > 0)) && !running && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                {done && (
                  <Button type="button" variant="secondary" onClick={resetAll}>
                    Import another file
                  </Button>
                )}
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  {featuresEnabled && createdFeatures > 0 && createdBugs === 0 ? (
                    <>
                      <span className="text-xs text-muted">
                        {createdFeatures} {createdFeatures === 1 ? "feature request" : "feature requests"} ready
                      </span>
                      <Button asChild>
                        <Link to={`/projects/${projectId}/features`}>View feature requests</Link>
                      </Button>
                    </>
                  ) : (
                    <>
                      {featuresEnabled && createdFeatures > 0 && (
                        <Button asChild variant="secondary">
                          <Link to={`/projects/${projectId}/features`}>View feature requests</Link>
                        </Button>
                      )}
                      {onViewReports ? (
                        <Button type="button" onClick={onViewReports}>
                          View reports
                        </Button>
                      ) : (
                        <Button asChild>
                          <Link to={`/projects/${projectId}?tab=all`}>View reports</Link>
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
