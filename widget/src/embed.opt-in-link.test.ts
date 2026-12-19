import { act } from "react";
import { describe, expect, it } from "vitest";

// embed.ts runs on import. Here a beta tester arrives from a link that opts
// them in.

const labels = () =>
  Array.from(document.getElementById("tellfix-widget")?.shadowRoot?.querySelectorAll("button") ?? []).map(
    (b) => b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "",
  );
const uiReady = () =>
  act(async () => {
    await import("./mount.tsx");
    await import("./widget-ui.tsx");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

describe("widget.js with data-opt-in, opened from a ?tellfix=on link", () => {
  it("opts the user in, shows our button, and takes the parameter out of the address", async () => {
    window.history.replaceState(null, "", "/pricing?ref=beta&tellfix=on");
    document.body.innerHTML = `<script data-project="pk_embed_link" data-endpoint="http://x/ingest" data-opt-in="on"></script>`;
    try {
      await act(() => import("./embed.ts"));
      await uiReady();
      expect(labels()).toEqual(["Send feedback"]);
      expect(window.Tellfix.isEnabled()).toBe(true);
      expect(localStorage.getItem("tellfix:opt-in:pk_embed_link")).toBe("on");
      expect(`${location.pathname}${location.search}`).toBe("/pricing?ref=beta");
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });
});
