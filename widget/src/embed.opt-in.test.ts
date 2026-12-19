import { act } from "react";
import { describe, expect, it, vi } from "vitest";

// embed.ts runs on import, so this file is one scenario: a page whose tag has
// data-opt-in="on", a user who opts in from the host's own toggle and out
// again, and a Turbo-style navigation in between.

const shadow = () => document.getElementById("tellfix-widget")?.shadowRoot ?? null;
const labels = () =>
  Array.from(shadow()?.querySelectorAll("button") ?? []).map(
    (b) => b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "",
  );
const uiReady = () =>
  act(async () => {
    await import("./mount.tsx");
    await import("./widget-ui.tsx");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
/** Wait, a tick at a time, for the lazily loaded UI to get somewhere. */
async function until(ok: () => boolean) {
  for (let i = 0; i < 200 && !ok(); i++) {
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
  }
}
const tag = `<script data-project="pk_embed_opt_in" data-endpoint="http://x/ingest" data-opt-in="on"></script>`;

describe("widget.js with data-opt-in", () => {
  it("hides our button until enable(), remembers it through a navigation, and hides it on disable()", async () => {
    document.body.innerHTML = `<main>page one</main>${tag}`;
    const changes: boolean[] = [];
    window.addEventListener("tellfix:enabled-change", (e) =>
      changes.push((e as CustomEvent<{ enabled: boolean }>).detail.enabled),
    );

    await act(() => import("./embed.ts"));
    await uiReady();
    expect(document.getElementById("tellfix-widget")).not.toBeNull();
    expect(labels()).toEqual([]);
    expect(window.Tellfix.isEnabled()).toBe(false);

    act(() => window.Tellfix.enable());
    await uiReady();
    expect(window.Tellfix.isEnabled()).toBe(true);
    expect(labels()).toEqual(["Send feedback"]);
    expect(localStorage.getItem("tellfix:opt-in:pk_embed_opt_in")).toBe("on");
    expect(changes).toEqual([true]);

    // a Turbo-style navigation: a new body, the tag run again
    const next = document.createElement("body");
    next.innerHTML = `<main>page two</main>${tag}`;
    document.body.replaceWith(next);
    vi.resetModules();
    await act(() => import("./embed.ts"));
    await uiReady();
    expect(document.querySelectorAll("#tellfix-widget")).toHaveLength(1);
    expect(labels()).toEqual(["Send feedback"]);

    // open, then opt out: the button goes, and the open widget closes
    // the first open loads the UI bundle (here the module) before it shows
    act(() => window.Tellfix.open());
    await until(() => labels().includes("Close"));
    expect(labels()).toContain("Close");
    act(() => window.Tellfix.disable());
    expect(window.Tellfix.isEnabled()).toBe(false);
    expect(labels()).toEqual([]);
    expect(localStorage.getItem("tellfix:opt-in:pk_embed_opt_in")).toBe("off");

    // the host's own "Report a bug" still opens it while opted out
    act(() => window.Tellfix.open());
    expect(labels()).toContain("Close");
  });
});
