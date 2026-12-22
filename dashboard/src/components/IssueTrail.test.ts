import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { CapturedMetadata } from "@tellfix/shared";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";

import { IssueTrail, type IssueTrailProps } from "./IssueTrail";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const T0 = 1_765_000_000_000;

function render(over: Partial<CapturedMetadata>, props: Omit<IssueTrailProps, "metadata"> = {}) {
  const metadata: CapturedMetadata = {
    url: "https://shop.test/checkout",
    title: "Checkout",
    viewport: { width: 1280, height: 800 },
    devicePixelRatio: 1,
    userAgent: "x",
    language: "en",
    timezone: "UTC",
    consoleErrors: [],
    ...over,
  };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(createElement(IssueTrail, { metadata, ...props })));
  return host;
}

describe("IssueTrail", () => {
  it("lists errors in red, warnings quietly, and requests with the failed ones in red", () => {
    const host = render({
      consoleErrors: ["TypeError: total is undefined"],
      console: [
        { at: T0, level: "warn", text: "Stock is low", repeats: 3 },
        { at: T0 + 2_000, level: "error", text: "TypeError: total is undefined" },
      ],
      requests: [
        { at: T0 + 1_000, method: "GET", url: "https://shop.test/api/cart", status: 200, ms: 40 },
        { at: T0 + 3_000, method: "POST", url: "https://shop.test/api/pay", status: 500, ms: 1200 },
      ],
    });
    const text = host.textContent ?? "";
    expect(text).toContain("Trail");
    expect(text).toContain("Errors · 1");
    expect(text).toContain("Failed · 1");
    expect(text).toContain("Stock is low ×3");

    const rows = [...host.querySelectorAll("li[title]")];
    expect(rows.map((row) => row.textContent)).toEqual(["GET /api/cart200 · 40 ms", "POST /api/pay500 · 1.2 s"]);
    // only the failed request is red
    expect(rows.map((row) => row.querySelectorAll(".text-error").length > 0)).toEqual([false, true]);
  });

  it("shows relative clocks (including negative pre-record clocks), highlights active row, and seeks on click", () => {
    const sought: number[] = [];
    const host = render(
      {
        console: [{ at: T0 + 14_000, level: "error", text: "TypeError: undefined" }],
        requests: [
          { at: T0 - 3_000, method: "GET", url: "https://shop.test/api/boot", status: 200, ms: 20 },
          { at: T0 + 14_000, method: "POST", url: "https://shop.test/api/checkout", status: 500, ms: 1200 },
        ],
      },
      { replayStart: T0, replayTime: 14_000, onSeek: (at) => sought.push(at) },
    );

    expect(host.textContent).toContain("-0:03");
    expect(host.textContent).toContain("0:14");

    // Latest row at or before replayStart + 14_000 is highlighted
    const activeItems = host.querySelectorAll('li[data-active="true"]');
    expect(activeItems).toHaveLength(1);
    expect(activeItems[0]?.textContent).toContain("POST /api/checkout");

    // Clicking pre-record row passes its epoch `at` to onSeek
    const buttons = [...host.querySelectorAll("li button")];
    act(() => (buttons[0] as HTMLButtonElement).click());
    expect(sought[0]).toBe(T0 - 3_000);
  });

  it("puts the slow interactions on the trail in time order, with a Slow tab, and seeks on click", () => {
    const sought: number[] = [];
    const host = render(
      {
        console: [{ at: T0 + 2_000, level: "error", text: "boom" }],
        slowInteractions: [
          { at: T0 + 1_000, type: "click", target: "button#pay", ms: 900 },
          { at: T0 + 3_000, type: "keypress", ms: 240 },
        ],
      },
      { replayStart: T0, replayTime: 0, onSeek: (at) => sought.push(at) },
    );
    const rows = () => [...host.querySelectorAll("li")].map((row) => row.textContent);
    expect(rows()).toEqual(["0:01slowClick on button#pay900 ms", "0:02errorboom", "0:03slowKey press240 ms"]);

    act(() => host.querySelector<HTMLButtonElement>("li button")?.click());
    expect(sought).toEqual([T0 + 1_000]);

    const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    act(() => tabs.find((t) => t.textContent === "Slow · 2")?.click());
    expect(rows()).toEqual(["0:01slowClick on button#pay900 ms", "0:03slowKey press240 ms"]);
  });

  it("says how long before the report a slow interaction was when there is no replay", () => {
    const host = render(
      { slowInteractions: [{ at: T0, type: "click", ms: 300 }] },
      { reportedAt: new Date(T0 + 4_000).toISOString() },
    );
    expect([...host.querySelectorAll("li")].map((row) => row.textContent)).toEqual(["slowClick300 ms · 4 s before"]);
  });

  it("shows no Slow tab for a report without slow interactions", () => {
    const host = render({ console: [{ at: T0, level: "warn", text: "low" }] });
    expect(host.textContent).not.toContain("Slow");
  });

  it("filters by keyword search and Errors/Failed tabs", () => {
    const host = render({
      console: [
        { at: T0 + 1_000, level: "warn", text: "Stock low" },
        { at: T0 + 2_000, level: "error", text: "Promo failed" },
      ],
      requests: [
        { at: T0 + 3_000, method: "GET", url: "https://shop.test/api/cart", status: 200, ms: 40 },
        { at: T0 + 4_000, method: "POST", url: "https://shop.test/api/checkout", status: 500, ms: 1200 },
      ],
    });

    const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    act(() => tabs.find((t) => t.textContent?.startsWith("Failed"))?.click());
    expect(host.querySelectorAll("li")).toHaveLength(1);
    expect(host.textContent).toContain("POST /api/checkout");

    act(() => tabs.find((t) => t.textContent?.startsWith("Errors"))?.click());
    expect(host.querySelectorAll("li")).toHaveLength(1);
    expect(host.textContent).toContain("Promo failed");

    act(() => tabs.find((t) => t.textContent === "All")?.click());
    expect(host.querySelectorAll("li")).toHaveLength(4);

    const search = host.querySelector<HTMLInputElement>('input[type="search"]');
    expect(search).not.toBeNull();
    act(() => {
      if (!search) return;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, "cart");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelectorAll("li")).toHaveLength(1);
    expect(host.textContent).toContain("/api/cart");
  });

  it("expands request inline details (Headers, Request, Response) and copies redacted cURL", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    const host = render({
      requests: [
        {
          at: T0 + 14_000,
          method: "POST",
          url: "https://shop.test/api/checkout?token=redacted",
          status: 500,
          ms: 1200,
          requestHeaders: { authorization: "redacted", "content-type": "application/json" },
          responseHeaders: { "content-type": "application/json", "x-request-id": "req_9f82a1c4" },
          requestBody: '{"promoCode":"SAVE20"}',
          responseBody: '{"error":"Promo validation failed","code":"PROMO_EXPIRED","token":"redacted"}',
        },
      ],
    });

    const rowBtn = host.querySelector<HTMLButtonElement>("li[title] > button");
    act(() => rowBtn?.click());

    // Default tab is Response when responseBody is present
    expect(host.textContent).toContain("Promo validation failed");
    expect(host.textContent).toContain("PROMO_EXPIRED");
    expect(host.textContent).toContain('"token": "redacted"');

    // Switch to Request tab
    const detailTabs = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Request details"] [role="tab"]')];
    act(() => detailTabs.find((t) => t.textContent === "Request")?.click());
    expect(host.textContent).toContain('"promoCode": "SAVE20"');

    // Switch to Headers tab
    act(() => detailTabs.find((t) => t.textContent === "Headers")?.click());
    expect(host.textContent).toContain('"authorization": "redacted"');
    expect(host.textContent).toContain('"x-request-id": "req_9f82a1c4"');

    // Copy as cURL
    const copyBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Copy as cURL",
    );
    expect(copyBtn).toBeDefined();
    await act(async () => {
      copyBtn?.click();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith(
      `curl -X POST 'https://shop.test/api/checkout?token=redacted' -H 'authorization: redacted' -H 'content-type: application/json' --data-raw '{"promoCode":"SAVE20"}'`,
    );
    expect(copyBtn?.textContent).toBe("Copied");
  });

  it("says so when the clipboard refuses the cURL", async () => {
    const writeText = vi.fn(() => Promise.reject(new DOMException("denied", "NotAllowedError")));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const error = vi.spyOn(toast, "error").mockImplementation(() => "");
    const host = render({
      requests: [
        {
          at: T0,
          method: "POST",
          url: "https://shop.test/api/pay",
          status: 500,
          requestBody: "{}",
          responseBody: "{}",
        },
      ],
    });
    act(() => host.querySelector<HTMLButtonElement>("li[title] > button")?.click());
    const copyBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Copy as cURL",
    );
    await act(async () => {
      copyBtn?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(error).toHaveBeenCalledWith("Couldn't copy to the clipboard");
    expect(copyBtn?.textContent).toBe("Copy as cURL");
  });

  it("shows an older report's console errors as before, and nothing else", () => {
    const host = render({ consoleErrors: ["boom"] });
    expect(host.textContent).toBe("Console errors · 1boom");
  });

  it("keeps regular font weight across active and inactive filter and request detail tabs", () => {
    const host = render({
      console: [{ at: T0 + 1_000, level: "error", text: "Boom" }],
      requests: [
        {
          at: T0 + 2_000,
          method: "POST",
          url: "https://shop.test/api/pay",
          status: 500,
          requestHeaders: { "content-type": "application/json" },
          requestBody: '{"ok":false}',
          responseBody: '{"error":"fail"}',
        },
      ],
    });

    const filterTabs = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Trail filters"] [role="tab"]')];
    expect(filterTabs.length).toBeGreaterThanOrEqual(3);
    for (const target of filterTabs) {
      act(() => target.click());
      for (const tab of filterTabs) {
        expect(tab.className).toContain("font-normal");
        expect(tab.className).not.toContain("font-bold");
        expect(tab.className).toContain("data-[state=active]:border-current");
        expect(tab.className).toContain("data-[state=active]:text-emphasis");
        if (tab === target) {
          expect(tab.getAttribute("aria-selected")).toBe("true");
          expect(tab.getAttribute("data-state")).toBe("active");
        } else {
          expect(tab.getAttribute("aria-selected")).toBe("false");
          expect(tab.getAttribute("data-state")).toBe("inactive");
        }
      }
    }

    // Switch back to All so the request row is visible, then expand it.
    act(() => filterTabs[0]?.click());
    act(() => host.querySelector<HTMLButtonElement>("li[title] > button")?.click());

    const detailTabs = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Request details"] [role="tab"]')];
    expect(detailTabs).toHaveLength(3);
    for (const target of detailTabs) {
      act(() => target.click());
      for (const tab of detailTabs) {
        expect(tab.className).toContain("font-normal");
        expect(tab.className).not.toContain("font-bold");
        expect(tab.className).toContain("data-[state=active]:border-current");
        expect(tab.className).toContain("data-[state=active]:text-emphasis");
        if (tab === target) {
          expect(tab.getAttribute("aria-selected")).toBe("true");
          expect(tab.getAttribute("data-state")).toBe("active");
        } else {
          expect(tab.getAttribute("aria-selected")).toBe("false");
          expect(tab.getAttribute("data-state")).toBe("inactive");
        }
      }
    }
  });

  it("shows nothing for a report with no errors and no trail", () => {
    expect(render({}).textContent).toBe("");
  });

  it("links both Trail filters and Request details tablists to tabpanels with roving tabIndex and Arrow-key navigation", async () => {
    const host = render({
      console: [{ at: T0 + 1_000, level: "error", text: "Boom" }],
      requests: [
        {
          at: T0 + 2_000,
          method: "POST",
          url: "https://shop.test/api/pay",
          status: 500,
          requestHeaders: { "content-type": "application/json" },
          requestBody: '{"ok":true}',
          responseBody: '{"err":true}',
        },
      ],
    });

    const filterTablist = host.querySelector<HTMLElement>('[role="tablist"][aria-label="Trail filters"]');
    expect(filterTablist).not.toBeNull();
    const filterTabs = [...(filterTablist?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])];
    expect(filterTabs).toHaveLength(3);
    const [allTab, errorsTab] = filterTabs;
    const activeFilterPanel = host.querySelector<HTMLElement>('[role="tabpanel"][data-state="active"]');
    expect(allTab?.getAttribute("aria-controls")).toBe(activeFilterPanel?.id);

    await act(async () => {
      allTab?.focus();
      await Promise.resolve();
    });
    expect(allTab?.tabIndex).toBe(0);
    expect(errorsTab?.tabIndex).toBe(-1);

    await act(async () => {
      allTab?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(document.activeElement).toBe(errorsTab);
    expect(errorsTab?.getAttribute("aria-selected")).toBe("true");

    // Return to All and expand the request row to test Request details tablist
    act(() => allTab?.click());
    act(() => host.querySelector<HTMLButtonElement>("li[title] > button")?.click());

    const detailsTablist = host.querySelector<HTMLElement>('[role="tablist"][aria-label="Request details"]');
    expect(detailsTablist).not.toBeNull();
    const detailsTabs = [...(detailsTablist?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])];
    expect(detailsTabs.map((t) => t.textContent)).toEqual(["Headers", "Request", "Response"]);
    const [headersTab, , responseTab] = detailsTabs;
    expect(responseTab?.getAttribute("aria-selected")).toBe("true");

    await act(async () => {
      responseTab?.focus();
      await Promise.resolve();
    });
    expect(responseTab?.tabIndex).toBe(0);
    expect(headersTab?.tabIndex).toBe(-1);

    await act(async () => {
      responseTab?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(document.activeElement).toBe(headersTab);
    expect(headersTab?.getAttribute("aria-selected")).toBe("true");
    const activeDetailsPanel = detailsTablist
      ?.closest('[data-slot="tabs"]')
      ?.querySelector<HTMLElement>('[role="tabpanel"][data-state="active"]');
    expect(headersTab?.getAttribute("aria-controls")).toBe(activeDetailsPanel?.id);
  });

  it("keeps the list and the open request's tab when the filter changes", () => {
    const host = render({
      requests: [
        {
          at: T0,
          method: "POST",
          url: "https://shop.test/api/pay",
          status: 500,
          requestBody: "{}",
          responseBody: "{}",
        },
      ],
    });
    const tab = (list: string, name: string) =>
      [...host.querySelectorAll<HTMLButtonElement>(`[aria-label="${list}"] [role="tab"]`)].find((t) =>
        t.textContent.startsWith(name),
      );
    act(() => host.querySelector<HTMLButtonElement>("li[title] > button")?.click());
    act(() => tab("Request details", "Headers")?.click());
    const list = host.querySelector("ul");

    act(() => tab("Trail filters", "Failed")?.click());
    expect(tab("Trail filters", "Failed")?.getAttribute("aria-selected")).toBe("true");
    // the same element, so its scroll stays too
    expect(host.querySelector("ul")).toBe(list);
    expect(tab("Request details", "Headers")?.getAttribute("aria-selected")).toBe("true");
  });

  it("interleaves user actions by timestamp, filters under Actions tab, matches search, and syncs with replay", () => {
    const sought: number[] = [];
    const host = render(
      {
        actions: [
          { at: T0 + 1_000, type: "navigate", url: "https://shop.test/checkout" },
          { at: T0 + 2_000, type: "input", target: "input#promo" },
          { at: T0 + 3_000, type: "click", target: "button#apply", label: "Apply", repeats: 2 },
        ],
        requests: [{ at: T0 + 4_000, method: "POST", url: "https://shop.test/api/promo", status: 500, ms: 120 }],
        console: [{ at: T0 + 5_000, level: "error", text: "Promo failed" }],
      },
      { replayStart: T0, replayTime: 3_000, onSeek: (at) => sought.push(at) },
    );

    const rows = () => [...host.querySelectorAll("li")].map((row) => row.textContent);
    expect(rows()).toEqual([
      "0:01navigate/checkout",
      "0:02inputinput#promo",
      '0:03click"Apply" button#apply ×2',
      "0:04POST /api/promo500 · 120 ms",
      "0:05errorPromo failed",
    ]);

    // Active row highlights the latest event at or before replayStart + 3_000
    const active = host.querySelectorAll('li[data-active="true"]');
    expect(active).toHaveLength(1);
    expect(active[0]?.textContent).toContain("button#apply");

    // Clicking an action row seeks to its timestamp
    act(() => host.querySelector<HTMLButtonElement>("li button")?.click());
    expect(sought).toEqual([T0 + 1_000]);

    // Actions tab filters to action rows only
    const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    act(() => tabs.find((t) => t.textContent === "Actions · 3")?.click());
    expect(rows()).toEqual(["0:01navigate/checkout", "0:02inputinput#promo", '0:03click"Apply" button#apply ×2']);

    // Search matches by selector or route path
    const search = host.querySelector<HTMLInputElement>('input[type="search"]');
    act(() => {
      if (!search) return;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, "promo");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(rows()).toEqual(["0:02inputinput#promo"]);
  });

  it("shows no Actions tab for a report without actions", () => {
    const host = render({ console: [{ at: T0, level: "warn", text: "low" }] });
    expect(host.textContent).not.toContain("Actions");
  });
});
