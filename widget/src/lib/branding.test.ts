import { createElement } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { applyBrandTokens, computeBrandPalette } from "./branding.ts";
import { Chooser } from "../components/Chooser.tsx";
import { Launcher } from "../components/Launcher.tsx";

function contrastRatio(hexA: string, hexB: string): number {
  const lum = (hex: string) => {
    const n = Number.parseInt(hex.slice(1), 16);
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
  };
  const a = lum(hexA);
  const b = lum(hexB);
  const hi = Math.max(a, b);
  const lo = Math.min(a, b);
  return (hi + 0.05) / (lo + 0.05);
}

let root: Root | null = null;
let hostEl: HTMLElement | null = null;

function mount(node: React.ReactNode): HTMLElement {
  hostEl = document.createElement("div");
  document.body.appendChild(hostEl);
  root = createRoot(hostEl);
  act(() => {
    root!.render(node);
  });
  return hostEl;
}

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  hostEl?.remove();
  hostEl = null;
});

describe("computeBrandPalette", () => {
  const sampleColors = [
    "#000000",
    "#FFFFFF",
    "#4F46E5",
    "#2563EB",
    "#059669",
    "#DC2626",
    "#FACC15",
    "#F97316",
    "#EC4899",
    "#14B8A6",
    "#808080",
    "#767676",
    "#A3E635",
  ];

  it.each(sampleColors)("guarantees WCAG AA (>= 4.5:1) contrast for %s", (hex) => {
    const palette = computeBrandPalette(hex);
    expect(palette).not.toBeNull();
    expect(palette!.bg).toBe(hex.toUpperCase());
    expect(["#000000", "#FFFFFF"]).toContain(palette!.text);
    expect(contrastRatio(palette!.bg, palette!.text)).toBeGreaterThanOrEqual(4.5);
    expect(palette!.hover).toMatch(/^#[0-9A-F]{6}$/);
    expect(palette!.hover).not.toBe(palette!.bg);
  });

  it("returns null for invalid hex values", () => {
    expect(computeBrandPalette("")).toBeNull();
    expect(computeBrandPalette("#fff")).toBeNull();
    expect(computeBrandPalette("red")).toBeNull();
    expect(computeBrandPalette("#GGGGGG")).toBeNull();
  });
});

describe("applyBrandTokens", () => {
  it("injects and removes a shadow-scoped style tag without setting inline styles on part=root", () => {
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "open" });
    const container = document.createElement("div");
    container.setAttribute("part", "root");
    shadow.appendChild(container);

    applyBrandTokens(container, "#4F46E5");
    const styleEl = shadow.querySelector("style[data-tellfix-brand-style]");
    expect(styleEl).not.toBeNull();
    expect(styleEl!.textContent).toContain("--bg-brand:#4F46E5");
    expect(styleEl!.textContent).toContain("--text-on-brand:#FFFFFF");
    // Inline style on part="root" must stay empty so host `[data-tellfix-host]::part(root)` overrides win.
    expect(container.style.getPropertyValue("--bg-brand")).toBe("");

    applyBrandTokens(container, null);
    expect(shadow.querySelector("style[data-tellfix-brand-style]")).toBeNull();
  });
});

describe("Launcher visual shapes", () => {
  it("renders default circle launcher with icon only and accessible name", () => {
    const el = mount(createElement(Launcher, { position: "bottom-right", onClick: () => {} }));
    const btn = el.querySelector<HTMLButtonElement>("button[data-tellfix-launcher]")!;
    expect(btn.getAttribute("data-shape")).toBeNull();
    expect(btn.getAttribute("aria-label")).toBe("Send feedback");
    expect(btn.textContent).toBe("");
  });

  it("renders pill and tab launchers with visible label", () => {
    const pillEl = mount(
      createElement(Launcher, {
        position: "bottom-right",
        onClick: () => {},
        launcherStyle: "pill",
        launcherLabel: "Report a bug",
      }),
    );
    const pillBtn = pillEl.querySelector<HTMLButtonElement>("button[data-tellfix-launcher]")!;
    expect(pillBtn.getAttribute("data-shape")).toBe("pill");
    expect(pillBtn.getAttribute("aria-label")).toBeNull();
    expect(pillBtn.textContent).toContain("Report a bug");

    act(() => root!.unmount());
    root = null;
    hostEl?.remove();

    const tabEl = mount(
      createElement(Launcher, {
        position: "bottom-left",
        onClick: () => {},
        launcherStyle: "tab",
      }),
    );
    const tabBtn = tabEl.querySelector<HTMLButtonElement>("button[data-tellfix-launcher]")!;
    expect(tabBtn.getAttribute("data-shape")).toBe("tab");
    expect(tabBtn.textContent).toContain("Send feedback");
  });
});

describe("Chooser logo rendering", () => {
  it("renders the uploaded logo in PanelHeader and hides it cleanly on error", () => {
    const el = mount(
      createElement(Chooser, {
        position: "bottom-right",
        canRecord: false,
        onScreenshot: () => {},
        onRecord: () => {},
        onCancel: () => {},
        widgetLogoUrl: "https://cdn.example/logo.png",
      }),
    );
    const img = el.querySelector<HTMLImageElement>("img")!;
    expect(img).not.toBeNull();
    expect(img.getAttribute("src")).toBe("https://cdn.example/logo.png");
    expect(img.getAttribute("alt")).toBe("");

    act(() => {
      img.dispatchEvent(new Event("error"));
    });
    expect(el.querySelector("img")).toBeNull();
  });
});
