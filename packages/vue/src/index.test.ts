import { createApp, defineComponent, h, nextTick, ref, type App } from "vue";
import { renderToString } from "vue/server-renderer";
import { afterEach, describe, expect, it } from "vitest";
import type { Identity, ReportField, SentrySource } from "@tellfix/core";
import { bindVue, type TellfixHandle } from "./index.ts";

type Options = {
  projectKey?: string;
  endpoint?: string;
  identity?: Identity;
  fields?: ReportField[];
  trigger?: string;
  optIn?: boolean;
  sentry?: SentrySource;
};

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
      setSentry: (source) => widget.calls.push(`sentry ${typeof source === "object" ? "sdk" : source}`),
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
    setSentry: (source: SentrySource) => current?.setSentry(source),
  };
  const kinds = {
    projectKey: "value",
    endpoint: "value",
    identity: "value",
    fields: "value",
    trigger: "value",
    optIn: "flag",
    sentry: "flag",
  } as const;
  return { widgets, ...bindVue(init, page, kinds) };
}

let app: App | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

/** Mounts a root that renders `<Tellfix>` with props from `state`. */
function mount(render: () => ReturnType<typeof h>) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  app = createApp(defineComponent({ setup: () => render }));
  app.mount(el);
}

describe("<Tellfix>", () => {
  it("puts the widget on the page once mounted, with the props that are set, and takes it off on unmount", () => {
    const web = fakeWeb();
    mount(() => h(web.Tellfix, { projectKey: "pk_1", trigger: "manual" }));
    expect(web.widgets).toHaveLength(1);
    expect(web.widgets[0]?.options).toEqual({ projectKey: "pk_1", trigger: "manual" });
    app?.unmount();
    app = null;
    expect(web.widgets[0]?.destroyed).toBe(true);
  });

  it("renders nothing on the server and starts no widget there", async () => {
    const web = fakeWeb();
    const html = await renderToString(
      createApp(defineComponent({ setup: () => () => h("main", [h(web.Tellfix, { projectKey: "pk_1" })]) })),
    );
    expect(html).toBe("<main><!----></main>");
    expect(web.widgets).toHaveLength(0);
  });

  it("follows identity: a change identifies, a sign-out clears it", async () => {
    const web = fakeWeb();
    const user = ref<Identity | undefined>({ name: "Ana" });
    mount(() => h(web.Tellfix, { projectKey: "pk_1", identity: user.value }));
    expect(web.widgets[0]?.options.identity).toEqual({ name: "Ana" });
    user.value = { name: "Bea" };
    await nextTick();
    user.value = undefined;
    await nextTick();
    expect(web.widgets[0]?.calls).toEqual(["identify Bea", "identify null"]);
  });

  it("leaves an identity set from code alone when it was never given one", async () => {
    const web = fakeWeb();
    const plan = ref("Pro");
    mount(() => h(web.Tellfix, { projectKey: "pk_1", fields: [{ label: "Plan", value: plan.value }] }));
    web.useTellfix().identify({ name: "Ana" });
    plan.value = "Team";
    await nextTick();
    expect(web.widgets[0]?.calls).toEqual(["identify Ana", "fields Team"]);
  });

  it("reads a flag written as a bare attribute as true", () => {
    const web = fakeWeb();
    // what the template compiler passes for <Tellfix project-key="pk_1" opt-in trigger="" />
    const attrs = { projectKey: "pk_1", optIn: "", trigger: "" } as unknown as Options;
    mount(() => h(web.Tellfix, attrs));
    expect(web.widgets[0]?.options).toEqual({ projectKey: "pk_1", optIn: true, trigger: "" });
  });

  it("hands a new sentry to the live widget, without starting a new one", async () => {
    const web = fakeWeb();
    const sentry = ref<SentrySource | undefined>(undefined);
    mount(() => h(web.Tellfix, { projectKey: "pk_1", sentry: sentry.value }));
    sentry.value = { getReplay: () => undefined } as unknown as SentrySource;
    await nextTick();
    sentry.value = undefined;
    await nextTick();
    expect(web.widgets).toHaveLength(1);
    expect(web.widgets[0]?.calls).toEqual(["sentry sdk", "sentry true"]);
  });

  it("starts a new widget for a new project key", async () => {
    const web = fakeWeb();
    const key = ref("pk_1");
    mount(() => h(web.Tellfix, { projectKey: key.value }));
    key.value = "pk_2";
    await nextTick();
    expect(web.widgets.map((w) => [w.options.projectKey, w.destroyed])).toEqual([
      ["pk_1", true],
      ["pk_2", false],
    ]);
  });
});

describe("useTellfix()", () => {
  it("opens the page's widget from anywhere, and does nothing before there is one", () => {
    const web = fakeWeb();
    const tellfix = web.useTellfix();
    tellfix.open();
    mount(() => h(web.Tellfix, { projectKey: "pk_1" }));
    tellfix.open();
    tellfix.start("feature");
    tellfix.close();
    tellfix.enable();
    expect(tellfix.isEnabled()).toBe(true);
    tellfix.disable();
    expect(web.widgets[0]?.calls).toEqual(["open", "start feature", "close", "enable", "disable"]);
  });
});
