import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it } from "vitest";
import type { Identity, ReportField } from "@tellfix/core";
import Layout from "./fixtures/Layout.svelte";
import { bindSvelte, type TellfixHandle } from "./index.ts";

type Options = { projectKey: string; identity?: Identity; fields?: ReportField[] };

/** A stand-in for web's init(): keeps what each widget was given and asked. */
function fakeWeb() {
  const widgets: { options: Options; calls: string[]; destroyed: boolean }[] = [];
  let current: TellfixHandle | null = null;
  const init = (options: Options): TellfixHandle => {
    const widget = { options, calls: [] as string[], destroyed: false };
    widgets.push(widget);
    const handle: TellfixHandle = {
      open: () => widget.calls.push("open"),
      start: (mode) => widget.calls.push(`start ${mode}`),
      close: () => widget.calls.push("close"),
      identify: (identity) => widget.calls.push(`identify ${identity?.name ?? null}`),
      setFields: (fields) => widget.calls.push(`fields ${fields.map((f) => f.value).join(",")}`),
      enable: () => widget.calls.push("enable"),
      disable: () => widget.calls.push("disable"),
      isEnabled: () => widget.calls.includes("enable"),
      setSentry: () => widget.calls.push("sentry"),
      destroy: () => {
        widget.destroyed = true;
        if (current === handle) current = null;
      },
    };
    current = handle;
    return handle;
  };
  const page = {
    open: () => current?.open(),
    start: (mode: string) => current?.start(mode),
    close: () => current?.close(),
    identify: (identity: Identity | null) => current?.identify(identity),
    setFields: (fields: ReportField[]) => current?.setFields(fields),
    enable: () => current?.enable(),
    disable: () => current?.disable(),
    isEnabled: () => current?.isEnabled() ?? false,
    setSentry: () => current?.setSentry(true),
  };
  return { widgets, bindings: bindSvelte(init, page) };
}

let mounted: Record<string, unknown> | null = null;
afterEach(() => {
  if (mounted) void unmount(mounted);
  mounted = null;
});

type State = { user: Identity | null; fields: ReportField[] };

/** Mounts the layout; returns how to change its state, flushed. */
function render(web: ReturnType<typeof fakeWeb>, initial: State) {
  let set: (next: Partial<State>) => void = () => {};
  mounted = mount(Layout, {
    target: document.body.appendChild(document.createElement("div")),
    props: { bindings: web.bindings, initial, expose: (fn: typeof set) => (set = fn) },
  });
  flushSync();
  return (next: Partial<State>) => {
    set(next);
    flushSync();
  };
}

describe("initTellfix()", () => {
  it("starts the widget on mount with the current user, and takes it off on unmount", () => {
    const web = fakeWeb();
    render(web, { user: { name: "Ana" }, fields: [] });
    expect(web.widgets).toHaveLength(1);
    expect(web.widgets[0]?.options).toEqual({ projectKey: "pk_1", identity: { name: "Ana" }, fields: [] });
    if (mounted) void unmount(mounted);
    mounted = null;
    flushSync();
    expect(web.widgets[0]?.destroyed).toBe(true);
  });

  it("follows the user: a change identifies, a sign-out clears it", () => {
    const web = fakeWeb();
    const set = render(web, { user: { name: "Ana" }, fields: [] });
    set({ user: { name: "Bea" } });
    set({ user: null });
    set({ user: null });
    expect(web.widgets[0]?.calls).toEqual(["identify Bea", "identify null"]);
  });

  it("does not clear an identity set from code when it never had a user", () => {
    const web = fakeWeb();
    const set = render(web, { user: null, fields: [] });
    web.bindings.useTellfix().identify({ name: "Ana" });
    set({ fields: [{ label: "Plan", value: "Team" }] });
    expect(web.widgets[0]?.calls).toEqual(["identify Ana", "fields Team"]);
  });
});

describe("initTellfix() with a getter that builds its values afresh", () => {
  it("passes on only what changed", () => {
    const web = fakeWeb();
    const set = render(web, { user: { name: "Ana" }, fields: [{ label: "Plan", value: "Pro" }] });
    set({ fields: [{ label: "Plan", value: "Pro" }] });
    set({ user: { name: "Ana" } });
    expect(web.widgets[0]?.calls).toEqual([]);
  });
});

describe("useTellfix()", () => {
  it("opens the page's widget from anywhere, and does nothing before there is one", () => {
    const web = fakeWeb();
    const tellfix = web.bindings.useTellfix();
    tellfix.open();
    render(web, { user: null, fields: [] });
    tellfix.start("screenshot");
    tellfix.close();
    tellfix.enable();
    expect(tellfix.isEnabled()).toBe(true);
    tellfix.disable();
    expect(web.widgets[0]?.calls).toEqual(["start screenshot", "close", "enable", "disable"]);
  });
});
