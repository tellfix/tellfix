import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Issue, IssueListItem, SimilarIssue } from "@tellfix/shared";

import { api } from "../lib/api";
import { MergeReportDialog, type MergeReportDialogProps } from "./MergeReportDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  document.body.style.overflow = "";
});

function makeIssue(overrides: Partial<Issue> & { id: string }): Issue {
  return {
    projectId: "p1",
    createdAt: "2026-12-16T14:14:00.000Z",
    status: "open",
    priority: "high",
    kind: "bug",
    text: `Report ${overrides.id}`,
    metadata: {
      url: "https://app.acme.dev/checkout",
      title: "Checkout",
      viewport: { width: 1440, height: 900 },
      devicePixelRatio: 2,
      userAgent: "Chrome",
      language: "en",
      timezone: "UTC",
      consoleErrors: [],
    },
    ...overrides,
  };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function renderDialog(props: Partial<MergeReportDialogProps> = {}) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  const fullProps: MergeReportDialogProps = {
    open: true,
    projectId: "p1",
    excludeIds: ["src-1"],
    busy: false,
    onCancel: vi.fn(),
    onMerge: vi.fn(),
    onCloseWithoutLinking: vi.fn(),
    ...props,
  };
  const rerender = (next: Partial<MergeReportDialogProps> = {}) => {
    Object.assign(fullProps, next);
    act(() => {
      root.render(<MergeReportDialog {...fullProps} />);
    });
  };
  rerender();
  return { host, props: fullProps, rerender };
}

describe("MergeReportDialog", () => {
  it("focuses the search box on open, traps Tab, blocks Escape while busy, and restores focus on close", async () => {
    const trigger = document.body.appendChild(document.createElement("button"));
    trigger.textContent = "Trigger";
    trigger.focus();

    vi.spyOn(api, "listIssuesPage").mockResolvedValue({
      issues: [makeIssue({ id: "t1", text: "Coupon code locks checkout" })],
      next: null,
      total: 1,
    });

    const onCancel = vi.fn();
    const { host, rerender } = renderDialog({ onCancel });
    await flush();

    const dialog = host.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    const searchInput = dialog?.querySelector<HTMLInputElement>('input[type="search"]');
    expect(document.activeElement).toBe(searchInput);

    // Shift+Tab from first focusable wraps to last focusable (Cancel, since Merge is disabled)
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }),
      );
    });
    const cancelBtn = [...dialog!.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Cancel",
    );
    expect(document.activeElement).toBe(cancelBtn);

    // Tab from last focusable wraps back to search input
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(searchInput);

    // Busy blocks Escape and backdrop clicks
    rerender({ busy: true });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      host.querySelector<HTMLElement>('[data-merge-dialog="true"]')?.click();
    });
    expect(onCancel).not.toHaveBeenCalled();

    // Not busy allows Escape and restores focus when closed
    rerender({ busy: false });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);

    rerender({ open: false });
    expect(document.activeElement).toBe(trigger);
  });

  it("shows similar candidates first when query is empty, excludes source IDs, and deduplicates recent open reports", async () => {
    const src = makeIssue({ id: "src-1", text: "Source report" });
    const sim = makeIssue({ id: "sim-1", text: "Similar coupon freeze", mergedCount: 3 });
    const openOther = makeIssue({ id: "open-2", text: "Another open report" });

    const listSpy = vi.spyOn(api, "listIssuesPage").mockResolvedValue({
      issues: [src, sim, openOther],
      next: null,
      total: 3,
    });

    const similarIssues: SimilarIssue[] = [{ issue: sim, score: 0.92, reasons: ["same_page"] }];
    const { host } = renderDialog({ excludeIds: ["src-1"], similarIssues });
    await flush();

    expect(listSpy).toHaveBeenCalledWith(
      "p1",
      expect.objectContaining({
        q: undefined,
        status: ["new", "open", "in_progress"],
        view: "summary",
      }),
    );

    const rowButtons = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] ul button')];
    expect(rowButtons.map((b) => b.querySelector("[title]")?.getAttribute("title"))).toEqual([
      "Similar coupon freeze",
      "Another open report",
    ]);
    expect(host.textContent).not.toContain("Source report");
    expect(host.textContent).toContain("3 merged");
  });

  it("queries backend with q and view=summary as the user types and submits selected target or unlinked close", async () => {
    const initial: IssueListItem[] = [makeIssue({ id: "open-1", text: "Initial open bug" })];
    const matched: IssueListItem[] = [
      makeIssue({ id: "src-1", text: "Self report matching coupon" }),
      makeIssue({ id: "target-9", text: "Promo apply returns 500 on expired code", status: "resolved" }),
    ];

    const listSpy = vi
      .spyOn(api, "listIssuesPage")
      .mockResolvedValueOnce({ issues: initial, next: null, total: 1 })
      .mockResolvedValueOnce({ issues: matched, next: null, total: 2 });

    const onMerge = vi.fn();
    const onCloseWithoutLinking = vi.fn();
    const { host } = renderDialog({ excludeIds: ["src-1"], onMerge, onCloseWithoutLinking });
    await flush();

    const searchInput = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    act(() => {
      setInputValue(searchInput, "coupon");
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    await flush();

    expect(listSpy).toHaveBeenLastCalledWith(
      "p1",
      expect.objectContaining({
        q: "coupon",
        status: undefined,
        view: "summary",
      }),
    );

    const rowButtons = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] ul button')];
    expect(rowButtons).toHaveLength(1);
    expect(rowButtons[0]?.textContent).toContain("Promo apply returns 500 on expired code");
    expect(rowButtons[0]?.textContent).toContain("Resolved");

    const mergeBtn = () =>
      [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
        (b) => b.textContent === "Merge report",
      )!;
    expect(mergeBtn().disabled).toBe(true);

    act(() => rowButtons[0]?.click());
    expect(mergeBtn().disabled).toBe(false);

    act(() => mergeBtn().click());
    expect(onMerge).toHaveBeenCalledWith(matched[1]);

    const closeWithoutLinkingBtn = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (b) => b.textContent === "Close without linking",
    )!;
    act(() => closeWithoutLinkingBtn.click());
    expect(onCloseWithoutLinking).toHaveBeenCalledTimes(1);
  });

  it("displays inline server errors and retries failed search requests", async () => {
    const listSpy = vi
      .spyOn(api, "listIssuesPage")
      .mockRejectedValueOnce(new Error("Search unavailable"))
      .mockResolvedValueOnce({
        issues: [makeIssue({ id: "t-1", text: "Recovered target" })],
        next: null,
        total: 1,
      });

    const { host } = renderDialog({
      error: "That report was merged into this one: reopen it before merging the other way",
    });
    await flush();

    const alerts = [...host.querySelectorAll('[role="dialog"] [role="alert"]')].map((el) => el.textContent);
    expect(alerts).toContain("Search unavailable");
    expect(alerts).toContain("That report was merged into this one: reopen it before merging the other way");

    const retryBtn = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (b) => b.textContent === "Retry",
    )!;
    await act(async () => {
      retryBtn.click();
      await Promise.resolve();
    });
    await flush();

    expect(listSpy).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("Recovered target");
  });
});
