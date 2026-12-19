import { describe, expect, it, vi } from "vitest";
import { pageWidget, type WidgetControls } from "./page-widget.ts";

const controls = (isOpen = false, enabled = false): WidgetControls => ({
  isOpen,
  open: vi.fn(),
  start: vi.fn(),
  close: vi.fn(),
  enabled,
  enable: vi.fn(),
  disable: vi.fn(),
});

describe("pageWidget", () => {
  it("does nothing, and is closed, while no widget has claimed the page", () => {
    expect(pageWidget.isOpen()).toBe(false);
    expect(pageWidget.isEnabled()).toBe(false);
    expect(() => {
      pageWidget.open();
      pageWidget.start("feature");
      pageWidget.close();
      pageWidget.enable();
      pageWidget.disable();
    }).not.toThrow();
  });

  it("reaches the widget that claimed the page, through calls made before it did", () => {
    const { open, start, enable, disable } = pageWidget;
    const widget = controls(true, true);
    const release = pageWidget.claim(widget);

    open();
    start("record");
    enable();
    disable();

    expect(pageWidget.isOpen()).toBe(true);
    expect(pageWidget.isEnabled()).toBe(true);
    expect(widget.enable).toHaveBeenCalledTimes(1);
    expect(widget.disable).toHaveBeenCalledTimes(1);
    expect(widget.open).toHaveBeenCalledTimes(1);
    expect(widget.start).toHaveBeenCalledWith("record");
    release();
  });

  it("tells its listeners when the page is claimed and given back", () => {
    const listener = vi.fn();
    const unsubscribe = pageWidget.subscribe(listener);

    const release = pageWidget.claim(controls(true));
    expect(listener).toHaveBeenCalledTimes(1);

    release();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(pageWidget.isOpen()).toBe(false);

    unsubscribe();
    pageWidget.claim(controls())();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("keeps the newer widget when an older one gives the page back late", () => {
    const older = controls();
    const newer = controls(true);
    const releaseOlder = pageWidget.claim(older);
    const releaseNewer = pageWidget.claim(newer);

    releaseOlder();
    pageWidget.close();

    expect(pageWidget.isOpen()).toBe(true);
    expect(newer.close).toHaveBeenCalledTimes(1);
    expect(older.close).not.toHaveBeenCalled();
    releaseNewer();
  });
});
