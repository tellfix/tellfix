import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { CapturedMetadata } from "@tellfix/shared";
import { afterEach, describe, expect, it } from "vitest";

import { IssueTrail } from "./IssueTrail";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

const T0 = 1_765_000_000_000;

function render(over: Partial<CapturedMetadata>, reportedAt?: string) {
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
  act(() => root.render(createElement(IssueTrail, { metadata, reportedAt })));
  return host;
}

describe("IssueTrail", () => {
  it("lists errors in red, warnings quietly, and requests with the failed ones in red", () => {
    const host = render({
      consoleErrors: ["TypeError: total is undefined"],
      console: [
        { at: T0, level: "warn", text: "Stock is low", repeats: 3 },
        { at: T0 + 1, level: "error", text: "TypeError: total is undefined" },
      ],
      requests: [
        { at: T0, method: "GET", url: "https://shop.test/api/cart", status: 200, ms: 40 },
        { at: T0 + 1, method: "POST", url: "https://shop.test/api/pay", status: 500, ms: 1200 },
      ],
    });
    const text = host.textContent ?? "";
    expect(text).toContain("Console errors · 1");
    expect(text).toContain("Console warnings · 1");
    expect(text).toContain("Stock is low ×3");
    expect(text).toContain("Requests · 2 · 1 failed");

    const rows = [...host.querySelectorAll("li[title]")];
    expect(rows.map((row) => row.textContent)).toEqual(["GET/api/cart200 · 40 ms", "POST/api/pay500 · 1.2 s"]);
    // only the failed request's outcome is red
    expect(rows.map((row) => row.querySelector(".text-error")?.textContent ?? null)).toEqual([null, "500 · 1.2 s"]);
  });

  it("shows an older report's console errors as before, and nothing else", () => {
    const host = render({ consoleErrors: ["boom"] });
    expect(host.textContent).toBe("Console errors · 1boom");
  });

  it("lists the slow interactions, newest first", () => {
    const host = render(
      {
        slowInteractions: [
          { at: T0, type: "keypress", ms: 240 },
          { at: T0 + 1_000, type: "click", target: "button#pay", ms: 900 },
        ],
      },
      new Date(T0 + 4_000).toISOString(),
    );
    expect(host.textContent).toContain("Slow interactions · 2");
    const rows = [...host.querySelectorAll("li")];
    expect(rows.map((row) => row.textContent)).toEqual(["Clickbutton#pay900 ms · 3 s before", "Key press–240 ms · 4 s before"]);
  });

  it("shows nothing for a report with no errors and no trail", () => {
    expect(render({}).textContent).toBe("");
  });
});
