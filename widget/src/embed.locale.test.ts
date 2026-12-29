import { describe, expect, it, vi } from "vitest";

// The script tag's button is drawn before widget-app.js, which has the
// languages, is fetched: it takes the project's from the access check.

vi.mock("./lib/load-app.ts", () => ({ loadApp: () => new Promise(() => {}) }));

describe("widget.js in the project's language", () => {
  it("names its button and its loading popover in it, once the access check says which", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ show: true, widgetLocale: "de", widgetLauncherStyle: "pill" })),
    );
    document.body.innerHTML = `<script data-project="pk_locale" data-endpoint="http://x/ingest"></script>`;
    await import("./embed.ts");
    const root = document.getElementById("tellfix-widget")!.shadowRoot!;
    const button = root.querySelector<HTMLButtonElement>("[data-tellfix-launcher]")!;
    await vi.waitFor(() => expect(button.textContent).toBe("Feedback senden"));

    button.click();
    await vi.waitFor(() => expect(root.querySelector("[data-tellfix-status]")?.textContent).toBe("Wird geöffnet..."));
    vi.unstubAllGlobals();
  });
});
