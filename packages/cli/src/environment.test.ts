import type { CapturedMetadata } from "@tellfix/shared";
import { describe, expect, it } from "vitest";

import { deviceSummary, environmentRows, isAppReport, logsLabel, placeName } from "./environment.ts";

const web: CapturedMetadata = {
  url: "https://shop.test/checkout",
  title: "Checkout",
  viewport: { width: 1280, height: 800 },
  devicePixelRatio: 2,
  userAgent: "Mozilla/5.0",
  language: "en",
  timezone: "UTC",
  consoleErrors: [],
};

const ios: CapturedMetadata = {
  ...web,
  url: "",
  title: "CheckoutViewController",
  viewport: { width: 393, height: 852 },
  userAgent: "Tellfix-iOS/0.1.0 (iPhone16,2; iOS 18.1) com.acme.app/2.3.0 (45)",
  language: "en-GB",
  timezone: "Europe/London",
  platform: "ios",
  app: { id: "com.acme.app", name: "Acme", version: "2.3.0", build: "45" },
  device: { model: "iPhone16,2", osName: "iOS", osVersion: "18.1", orientation: "portrait", network: "wifi" },
};

describe("environmentRows", () => {
  it("gives a web report its page, viewport, browser and locale", () => {
    expect(environmentRows(web)).toEqual([
      { label: "Page", text: "Checkout", href: "https://shop.test/checkout" },
      { label: "Viewport", text: "1280 × 800 @2x" },
      { label: "Browser", text: "Mozilla/5.0" },
      { label: "Locale", text: "en, UTC" },
    ]);
  });

  it("gives an app report its screen, app, device and network, and no browser or viewport", () => {
    expect(environmentRows(ios)).toEqual([
      { label: "Screen", text: "CheckoutViewController" },
      { label: "App", text: "Acme 2.3.0 (45), com.acme.app" },
      { label: "Device", text: "iPhone16,2, iOS 18.1, portrait" },
      { label: "Network", text: "Wi-Fi" },
      { label: "Locale", text: "en-GB, Europe/London" },
    ]);
  });

  it("links a screen only when the app gave a deep link", () => {
    expect(environmentRows({ ...ios, url: "acme://checkout" })[0]).toEqual({
      label: "Screen",
      text: "CheckoutViewController",
      href: "acme://checkout",
    });
  });

  it("leaves out what an app report doesn't carry", () => {
    const { app: _app, device: _device, ...bare } = ios;
    expect(environmentRows({ ...bare, title: "" }).map((row) => row.label)).toEqual(["Locale"]);
  });

  it("reads a report with platform web as any web report", () => {
    expect(environmentRows({ ...web, platform: "web" })).toEqual(environmentRows(web));
  });
});

describe("the parts", () => {
  it("names the maker once", () => {
    const pixel = { model: "Pixel 8", manufacturer: "Google", osName: "Android", osVersion: "15" };
    expect(deviceSummary(pixel)).toBe("Google Pixel 8, Android 15");
    expect(deviceSummary({ ...pixel, model: "samsung SM-S921B", manufacturer: "samsung" })).toBe(
      "samsung SM-S921B, Android 15",
    );
  });

  it("calls an app's errors recent logs", () => {
    expect(logsLabel(web)).toBe("Console errors");
    expect(logsLabel(ios)).toBe("Recent logs");
    expect(isAppReport({ platform: "android" })).toBe(true);
    expect(isAppReport({})).toBe(false);
  });

  it("names the place by title, then address, then the app", () => {
    expect(placeName(web)).toBe("Checkout");
    expect(placeName({ ...web, title: " " })).toBe("https://shop.test/checkout");
    expect(placeName({ ...ios, title: "" })).toBe("Acme");
    expect(placeName({ ...ios, title: "", app: undefined })).toBe("");
  });
});
