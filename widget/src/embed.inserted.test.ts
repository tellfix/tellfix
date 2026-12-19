import { act } from "react";
import { describe, expect, it } from "vitest";

// widget.js put on the page by another script after the page has loaded, the
// way Segment's Analytics.js loads a device-mode destination's script: a new
// async <script> with the settings as data-* attributes and a "status"
// attribute of the loader's own, inserted before the page's first script. By
// then the document is "complete", the tag is nowhere near the end of <body>,
// and other scripts sit around it. The widget must still find its tag, boot,
// and take who is reporting from a call made once `window.Tellfix` exists.

const shadow = () => document.getElementById("tellfix-widget")?.shadowRoot ?? null;
const labels = () =>
  Array.from(shadow()?.querySelectorAll("button") ?? []).map(
    (b) => b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "",
  );

/** Let the widget's lazily loaded UI (`mount.tsx`, as widget-app.js is in
 *  tests, and its `widget-ui.tsx` chunk) arrive and render. */
const uiReady = () =>
  act(async () => {
    await import("./mount.tsx");
    await import("./widget-ui.tsx");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

describe("widget.js inserted by a loader after the page has loaded", () => {
  it("reads the inserted tag's attributes and boots", async () => {
    document.body.innerHTML = `
      <main><h1>Shop</h1><button id="help-bug">Report a bug</button></main>
      <script>/* the page's own analytics snippet */</script>
      <script src="https://cdn.example/app.js"></script>
    `;
    expect(document.readyState).toBe("complete");

    // What the loader does, step by step.
    const tag = document.createElement("script");
    tag.type = "text/javascript";
    tag.src = "https://app.tellfix.app/widget.js";
    tag.async = true;
    tag.setAttribute("status", "loading");
    for (const [name, value] of Object.entries({
      "data-project": "pk_inserted",
      "data-endpoint": "http://x/ingest",
      "data-position": "top-left",
      "data-theme": "light",
      "data-mode": "mount",
      "data-mount": "#help-bug",
    })) {
      tag.setAttribute(name, value);
    }
    const first = document.getElementsByTagName("script")[0];
    first?.parentElement?.insertBefore(tag, first);
    expect(document.querySelector("script")).toBe(tag);

    await act(() => import("./embed.ts"));
    tag.setAttribute("status", "loaded");

    // The loader waits for this before it calls anything.
    expect(typeof window.Tellfix?.identify).toBe("function");
    expect(document.getElementById("tellfix-widget")).not.toBeNull();
    expect(shadow()).not.toBeNull();
    // "mount" mode and its selector, both from the inserted tag: no floating
    // button of ours, and the page's own button opens the chooser.
    expect(labels()).toEqual([]);
    act(() => document.getElementById("help-bug")?.click());
    await uiReady();
    expect(labels().some((l) => l.startsWith("Screenshot"))).toBe(true);
    act(() => window.Tellfix.close());

    // The loader's identify call, after boot, doesn't throw or reboot.
    act(() => window.Tellfix.identify({ id: "u-1", email: "ana@example.com", name: "Ana Lima" }));
    act(() => window.Tellfix.identify(null));
    expect(document.querySelectorAll("#tellfix-widget")).toHaveLength(1);
  });
});
