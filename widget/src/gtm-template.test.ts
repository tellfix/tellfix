import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { POSITIONS, readConfig, SETTINGS, THEMES, type Setting, type WidgetConfig } from "./lib/config.ts";

// The Google Tag Manager template (integrations/gtm/template.tpl), held to the
// widget it loads. Its code runs here against stand-ins for GTM's sandboxed
// APIs, and the URL it builds goes through readConfig(), so a field the
// template offers is one the widget reads, under the name it reads it by. The
// template's own Tests tab runs here too, on the same stand-ins.

const TEMPLATE = readFileSync(new URL("../../integrations/gtm/template.tpl", import.meta.url), "utf8");
const WIDGET_URL = "https://app.tellfix.app/widget.js";

/** The template's sections, by name: `___INFO___` → `INFO`. */
const sections = new Map<string, string>();
for (const [, name = "", body = ""] of TEMPLATE.matchAll(
  /^___([A-Z_]+)___\n([\s\S]*?)(?=^___[A-Z_]+___$|(?![\s\S]))/gm,
)) {
  sections.set(name, body.trim());
}
const section = (name: string) => {
  const body = sections.get(name);
  if (body === undefined) throw new Error(`template.tpl has no ___${name}___`);
  return body;
};

interface Param {
  type: string;
  name: string;
  defaultValue?: unknown;
  selectItems?: { value: string }[];
  radioItems?: { value: string; subParams?: Param[] }[];
  subParams?: Param[];
}
const PARAMS: Param[] = JSON.parse(section("TEMPLATE_PARAMETERS"));
const CODE = section("SANDBOXED_JS_FOR_WEB_TEMPLATE");

/** Every field, the ones inside groups and radio buttons too. */
function fields(list: Param[]): Param[] {
  return list.flatMap((p) => [
    p,
    ...fields(p.subParams ?? []),
    ...fields((p.radioItems ?? []).flatMap((r) => r.subParams ?? [])),
  ]);
}
const FIELDS = new Map(fields(PARAMS).map((p) => [p.name, p]));
const field = (name: string) => {
  const found = FIELDS.get(name);
  if (!found) throw new Error(`template.tpl has no field ${name}`);
  return found;
};
const options = (p: Param) => (p.selectItems ?? p.radioItems ?? []).map((i) => i.value);

/** Each setting the widget reads from its URL, and the template field that fills it. */
const FIELD_FOR: Record<Exclude<Setting, "endpoint">, string> = {
  project: "projectKey",
  mode: "mode",
  mount: "mount",
  position: "position",
  theme: "theme",
  "feature-requests": "featureRequests",
  network: "network",
  console: "console",
};

type Calls = Map<string, unknown[][]>;
type Api = (...args: unknown[]) => unknown;

/** Runs the template's code as GTM would, with its APIs stood in for (or
 *  replaced by `mocks`), and returns every call made to them. */
function runTemplate(data: Record<string, unknown>, mocks: Record<string, Api> = {}): Calls {
  const calls: Calls = new Map();
  const spy =
    (name: string, impl?: Api): Api =>
    (...args) => {
      calls.set(name, [...(calls.get(name) ?? []), args]);
      return impl?.(...args);
    };
  // What GTM gives a web tag template for the APIs it requires. injectScript
  // by default neither loads nor fails, as in GTM's own tests.
  const apis: Record<string, Api> = {
    injectScript: () => undefined,
    callInWindow: () => undefined,
    encodeUriComponent: (value) => encodeURIComponent(String(value)),
    logToConsole: () => undefined,
    makeString: String,
  };
  const require = (name: string): Api => {
    const impl = mocks[name] ?? apis[name];
    if (!impl) throw new Error(`the template requires ${name}, which this test does not stand in for`);
    return spy(name, impl);
  };
  const withCallbacks = { ...data, gtmOnSuccess: spy("gtmOnSuccess"), gtmOnFailure: spy("gtmOnFailure") };
  // eslint-disable-next-line typescript/no-implied-eval, no-new-func -- the template's code is what's under test
  new Function("require", "data", CODE)(require, withCallbacks);
  return calls;
}

/** The form a user who changes nothing submits. */
const DEFAULTS = Object.fromEntries(
  [...FIELDS.values()].filter((p) => p.defaultValue !== undefined).map((p) => [p.name, p.defaultValue]),
);

/** The URL the template injects for a filled-in form, read back by the widget. */
function configFor(form: Record<string, unknown>): { url: string; config: WidgetConfig | null } {
  let url = "";
  runTemplate({ ...DEFAULTS, ...form }, { injectScript: (src) => void (url = String(src)) });
  const tag = document.createElement("script");
  tag.src = url;
  return { url, config: readConfig(tag) };
}

describe("the GTM template's form", () => {
  it("has a field for every setting the widget reads from its URL, but the endpoint", () => {
    expect(Object.keys(FIELD_FOR).sort()).toEqual(SETTINGS.filter((s) => s !== "endpoint").sort());
    for (const name of Object.values(FIELD_FOR)) field(name);
  });

  it("offers exactly the positions, themes, modes and console levels the widget knows", () => {
    expect(options(field("position")).sort()).toEqual([...POSITIONS].sort());
    expect(options(field("theme")).sort()).toEqual([...THEMES].sort());
    expect(options(field("mode")).sort()).toEqual(["floating", "mount"]);
    expect(options(field("console")).sort()).toEqual(["all", "warn"]);
  });

  it("starts from the widget's own defaults", () => {
    expect(configFor({ projectKey: "pk_test" }).config).toEqual(
      readConfig(
        Object.assign(document.createElement("script"), {
          src: `${WIDGET_URL}?project=pk_test&endpoint=${encodeURIComponent("https://app.tellfix.app/ingest")}`,
        }),
      ),
    );
    expect(DEFAULTS).toMatchObject({
      position: "bottom-right",
      theme: "dark",
      mode: "floating",
      featureRequests: true,
      network: true,
      console: "warn",
    });
  });
});

describe("the GTM template's code", () => {
  it("builds a URL the widget reads every setting from", () => {
    const { url, config } = configFor({
      projectKey: "pk_test",
      mode: "mount",
      mount: "#help .report",
      position: "top-left",
      theme: "system",
      featureRequests: false,
      network: false,
      console: "all",
    });
    expect(url.startsWith(`${WIDGET_URL}?`)).toBe(true);
    expect(config).toEqual({
      projectKey: "pk_test",
      endpoint: "https://app.tellfix.app/ingest",
      trigger: "manual",
      mount: "#help .report",
      position: "top-left",
      theme: "system",
      featureRequests: false,
      network: false,
      console: "all",
      draggable: true,
      shortcuts: true,
      optIn: false,
      optInLink: true,
      commentsForAgent: true,
      actions: true,
      sentry: true,
    });
  });

  it("puts in the URL only settings the widget reads", () => {
    const { url } = configFor({
      projectKey: "pk_test",
      mode: "mount",
      mount: "#x",
      position: "top-left",
      theme: "light",
      featureRequests: false,
      network: false,
      console: "all",
    });
    const names = [...new URL(url).searchParams.keys()];
    expect(names.length).toBe(SETTINGS.length);
    for (const name of names) expect(SETTINGS, name).toContain(name);
  });

  it("calls only Tellfix.identify on the page, after the script loads", () => {
    const calls = runTemplate(
      { ...DEFAULTS, projectKey: "pk_test", userId: "u-1" },
      { injectScript: (_url, onSuccess) => (onSuccess as () => void)() },
    );
    expect(calls.get("callInWindow")).toEqual([["Tellfix.identify", { id: "u-1" }]]);
  });
});

describe("the GTM template's permissions", () => {
  interface Value {
    type: number;
    string?: string;
    boolean?: boolean;
    listItem?: Value[];
    mapKey?: Value[];
    mapValue?: Value[];
  }
  interface Permission {
    instance: { key: { publicId: string }; param: { key: string; value: Value }[] };
  }
  const PERMISSIONS: Permission[] = JSON.parse(section("WEB_PERMISSIONS"));
  const permission = (id: string) => PERMISSIONS.find((p) => p.instance.key.publicId === id);

  it("injects only widget.js from app.tellfix.app", () => {
    const urls = permission("inject_script")?.instance.param.find((p) => p.key === "urls")?.value.listItem;
    expect(urls?.map((u) => u.string)).toEqual([`${WIDGET_URL}*`]);
  });

  it("may only call Tellfix.identify, not read or write anything on window", () => {
    const keys = permission("access_globals")?.instance.param.find((p) => p.key === "keys")?.value.listItem ?? [];
    const granted = keys.map((k) =>
      Object.fromEntries(
        (k.mapKey ?? []).map((name, i) => [name.string, k.mapValue?.[i]?.string ?? k.mapValue?.[i]?.boolean]),
      ),
    );
    expect(granted).toEqual([{ key: "Tellfix.identify", read: false, write: false, execute: true }]);
  });

  it("asks for no permission beyond those and debug-only logging", () => {
    expect(PERMISSIONS.map((p) => p.instance.key.publicId).sort()).toEqual([
      "access_globals",
      "inject_script",
      "logging",
    ]);
    const logging = permission("logging")?.instance.param.find((p) => p.key === "environments")?.value.string;
    expect(logging).toBe("debug");
  });
});

/** The Tests tab as GTM exports it: YAML with a `scenarios` list of `name`
 *  and a `code: |-` block each, and a `setup: |-` block. Read for that shape
 *  only, which is all GTM writes. */
function readTests(yaml: string): { scenarios: { name: string; code: string }[]; setup: string } {
  const block = (lines: string[], indent: number) =>
    lines
      .map((line) => line.slice(indent))
      .join("\n")
      .trim();
  const [list = "", setupBlock = ""] = yaml.split(/^setup: \|-$/m);
  const scenarios = list
    .replace(/^scenarios:\n/, "")
    .split(/^- name: /m)
    .filter((entry) => entry.trim())
    .map((entry) => {
      const [name = "", codeLine, ...code] = entry.split("\n");
      if (codeLine !== "  code: |-") throw new Error(`scenario ${name} has no code block`);
      return { name, code: block(code, 4) };
    });
  return { scenarios, setup: block(setupBlock.split("\n"), 2) };
}

describe("the GTM template's Tests tab", () => {
  const { scenarios, setup } = readTests(section("TESTS"));

  it("has the scenarios the gallery listing promises", () => {
    expect(scenarios.length).toBeGreaterThan(4);
  });

  // GTM's test API, on the same stand-ins as above.
  it.each(scenarios.map((s) => [s.name, s.code] as const))("%s", (_name, code) => {
    const mocks: Record<string, Api> = {};
    let calls: Calls = new Map();
    const runCode = (data: Record<string, unknown>) => void (calls = runTemplate(data, mocks));
    const mock = (name: string, impl: Api) => void (mocks[name] = impl);
    const assertApi = (name: string) => ({
      wasCalled: () => expect(calls.get(name)?.length ?? 0, `${name} was called`).toBeGreaterThan(0),
      wasNotCalled: () => expect(calls.get(name) ?? [], `${name} was not called`).toEqual([]),
      wasCalledWith: (...args: unknown[]) => expect(calls.get(name) ?? []).toContainEqual(args),
    });
    const assertThat = (actual: unknown) => ({
      isEqualTo: (expected: unknown) => expect(actual).toEqual(expected),
      isDefined: () => expect(actual).toBeDefined(),
      isUndefined: () => expect(actual).toBeUndefined(),
    });
    // eslint-disable-next-line typescript/no-implied-eval, no-new-func -- the scenarios are code GTM runs
    new Function("mock", "runCode", "assertApi", "assertThat", `${setup}\n${code}`)(
      mock,
      runCode,
      assertApi,
      assertThat,
    );
  });
});
