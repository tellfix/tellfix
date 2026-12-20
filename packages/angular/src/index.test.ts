import {
  PLATFORM_ID,
  createEnvironmentInjector,
  signal,
  type ApplicationRef,
  type EnvironmentInjector,
} from "@angular/core";
import { createApplication } from "@angular/platform-browser";
import { afterEach, describe, expect, it } from "vitest";
import type { Identity, ReportField } from "@tellfix/core";
import { bindAngular, type AngularOptions, type TellfixHandle } from "./index.ts";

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
  return { widgets, ...bindAngular(init, page) };
}

let app: ApplicationRef | null = null;
afterEach(() => {
  if (app && !app.destroyed) app.destroy();
  app = null;
});

async function start(
  web: ReturnType<typeof fakeWeb>,
  options: AngularOptions<Options> | (() => AngularOptions<Options>),
) {
  app = await createApplication({ providers: [web.provideTellfix(options)] });
  app.tick();
  return app;
}

describe("provideTellfix()", () => {
  it("starts the widget with the app, and takes it off when the app is destroyed", async () => {
    const web = fakeWeb();
    const started = await start(web, { projectKey: "pk_1", identity: { name: "Ana" } });
    expect(web.widgets.map((w) => w.options)).toEqual([
      { projectKey: "pk_1", identity: { name: "Ana" }, fields: undefined },
    ]);
    started.destroy();
    expect(web.widgets[0]?.destroyed).toBe(true);
  });

  it("follows a signal: a change identifies, a sign-out clears it", async () => {
    const web = fakeWeb();
    const user = signal<Identity | null>({ name: "Ana" });
    const started = await start(web, { projectKey: "pk_1", identity: user });
    expect(web.widgets[0]?.options.identity).toEqual({ name: "Ana" });
    user.set({ name: "Bea" });
    started.tick();
    user.set(null);
    started.tick();
    expect(web.widgets[0]?.calls).toEqual(["identify Bea", "identify null"]);
  });

  it("reads its options from services when given a function", async () => {
    const web = fakeWeb();
    const plan = signal("Pro");
    const started = await start(web, () => ({ projectKey: "pk_1", fields: () => [{ label: "Plan", value: plan() }] }));
    plan.set("Team");
    started.tick();
    expect(web.widgets[0]?.options.fields).toEqual([{ label: "Plan", value: "Pro" }]);
    expect(web.widgets[0]?.calls).toEqual(["fields Team"]);
  });

  it("does nothing under server rendering", async () => {
    const web = fakeWeb();
    // afterEach destroys it
    app = await createApplication();
    const server: EnvironmentInjector = createEnvironmentInjector(
      [{ provide: PLATFORM_ID, useValue: "server" }, web.provideTellfix({ projectKey: "pk_1" })],
      app.injector,
    );
    expect(web.widgets).toHaveLength(0);
    server.destroy();
  });
});

describe("injectTellfix()", () => {
  it("opens the page's widget from any component or service", async () => {
    const web = fakeWeb();
    const started = await start(web, { projectKey: "pk_1" });
    const tellfix = started.injector.runInContext(() => web.injectTellfix());
    tellfix.open();
    tellfix.start("feature");
    tellfix.enable();
    expect(tellfix.isEnabled()).toBe(true);
    tellfix.disable();
    expect(web.widgets[0]?.calls).toEqual(["open", "start feature", "enable", "disable"]);
  });
});
