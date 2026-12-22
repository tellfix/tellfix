import { expect, it, vi } from "vitest";

// A visitor the access check hides the widget from, who clicked before it
// answered: whatever becomes of the load, there is nothing to show them.

const state = vi.hoisted(() => ({
  rejectLoad: null as ((err: Error) => void) | null,
  answer: null as ((access: { show: boolean }) => void) | null,
}));

vi.mock("./lib/load-app.ts", () => ({
  loadApp: () => new Promise((_, reject) => (state.rejectLoad = reject)),
}));
vi.mock("@tellfix/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tellfix/core")>()),
  tellfixTransport: () => ({
    send: async () => ({ id: "r1" }),
    access: () => new Promise((resolve) => (state.answer = resolve)),
  }),
}));

it("shows no status to a visitor the widget is hidden from", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    document.body.innerHTML = `<script data-project="pk_denied" data-endpoint="http://x/ingest"></script>`;
    await import("./embed.ts");
    const shadow = document.getElementById("tellfix-widget")?.shadowRoot;
    shadow?.querySelector<HTMLButtonElement>("[data-tellfix-launcher]")?.click();
    await vi.advanceTimersByTimeAsync(150);
    expect(shadow?.querySelector('[data-tellfix-status="loading"]')).not.toBeNull();

    state.answer?.({ show: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(shadow?.querySelector("[data-tellfix-launcher], [data-tellfix-status]")).toBeNull();

    state.rejectLoad?.(new Error("Couldn't load widget-app.js"));
    await vi.advanceTimersByTimeAsync(200);
    expect(shadow?.querySelector("[data-tellfix-status]")).toBeNull();
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});
