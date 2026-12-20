import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import type { Trial } from "@tellfix/shared";
import { afterEach, describe, expect, it } from "vitest";

import { TrialCard } from "./TrialCard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

function trial(daysRemaining: number): Trial {
  return {
    status: "active",
    startedAt: "2026-12-10T00:00:00.000Z",
    endsAt: "2026-12-24T00:00:00.000Z",
    totalDays: 14,
    daysRemaining,
  };
}

async function render(t: Trial) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(TrialCard, { trial: t })));
  });
  return host;
}

describe("TrialCard", () => {
  it("counts the days left as the server reports them, with a link to choose a plan", async () => {
    const host = await render(trial(7));
    expect(host.textContent).toContain("Free trial");
    expect(host.textContent).toContain("7 days left");
    const bar = host.querySelector('[role="progressbar"]');
    expect(bar?.getAttribute("aria-valuenow")).toBe("7");
    expect(bar?.getAttribute("aria-valuemax")).toBe("14");
    expect((bar?.firstElementChild as HTMLElement | null)?.style.width).toBe("50%");
    expect(host.querySelector("a")?.getAttribute("href")).toBe("/billing");
    expect(host.querySelector("a")?.textContent).toBe("Choose a plan");
  });

  it("says 1 day, not 1 days", async () => {
    expect((await render(trial(1))).textContent).toContain("1 day left");
  });
});
