import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  POSITIONS,
  readConfig,
  SETTINGS,
  THEMES,
  type Setting,
  type WidgetConfig,
} from "../../../widget/src/lib/config.ts";
import type { Settings } from "../tellfix-web/src/generated-types.ts";
import destination from "../tellfix-web/src/index.ts";
import type { Tellfix } from "../tellfix-web/src/types.ts";

// The Segment destination (tellfix-web/), held to the widget it loads. Its
// settings become the tag's data-* attributes, and readConfig() reads that
// tag here, so a setting it offers is one the widget reads, under the name it
// reads it by, and a setting the widget gains for loaders (SETTINGS, which
// the Google Tag Manager template follows too) fails this until the
// destination offers it as well. Segment's runtime is played by the stand-ins in
// stubs/ and the fake loader below.

const settings = destination.settings ?? {};
const choices = (name: string) => (settings[name]?.choices ?? []).map((c) => c.value);

/** What readConfig() makes of the tag the destination asks Segment to insert. */
async function configFor(chosen: Partial<Settings>): Promise<WidgetConfig | null> {
  const { deps, tags } = segment();
  await destination.initialize({ settings: { projectKey: "pk_test", ...chosen }, analytics: analytics() }, deps);
  return readConfig(tags[0] ?? null);
}

/** Segment's loadScript() and resolveWhen(), as their contracts have them: a
 *  new async tag with the given attributes, and a wait for a condition. The
 *  widget "loads" by publishing window.Tellfix. */
function segment(api: Tellfix = { identify: vi.fn(), setFields: vi.fn() }) {
  const tags: HTMLScriptElement[] = [];
  const deps = {
    loadScript: vi.fn(async (src: string, attributes: Record<string, string> = {}) => {
      const tag = document.createElement("script");
      tag.src = src;
      tag.async = true;
      for (const [name, value] of Object.entries(attributes)) tag.setAttribute(name, value);
      document.head.prepend(tag);
      tags.push(tag);
      window.Tellfix = api;
      return tag;
    }),
    resolveWhen: vi.fn(async (condition: () => boolean) => {
      expect(condition()).toBe(true);
    }),
  };
  return { deps, tags, api };
}

/** Analytics.js's event emitter, as far as the destination uses it. */
function analytics() {
  const handlers = new Map<string, (() => void)[]>();
  return {
    on: (event: string, handler: () => void) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
    emit: (event: string) => {
      for (const handler of handlers.get(event) ?? []) handler();
    },
  };
}

beforeEach(() => {
  document.head.innerHTML = "";
  delete window.Tellfix;
});

describe("the Segment destination's settings", () => {
  it("give the widget, with only a project key, what a pasted tag does", async () => {
    const pasted = document.createElement("script");
    pasted.dataset.project = "pk_test";
    pasted.dataset.endpoint = "https://app.tellfix.app/ingest";
    expect(await configFor({})).toEqual(readConfig(pasted));
  });

  it("load widget.js from beside the endpoint, for Tellfix's cloud and for one hosted elsewhere", async () => {
    const cloud = segment();
    await destination.initialize({ settings: { projectKey: "pk_test" }, analytics: analytics() }, cloud.deps);
    expect(cloud.deps.loadScript.mock.calls[0]?.[0]).toBe("https://app.tellfix.app/widget.js");

    const own = segment();
    await destination.initialize(
      {
        settings: { projectKey: "pk_test", endpoint: "https://bugs.example.com/tellfix/ingest" },
        analytics: analytics(),
      },
      own.deps,
    );
    expect(own.deps.loadScript.mock.calls[0]?.[0]).toBe("https://bugs.example.com/tellfix/widget.js");
    expect(readConfig(own.tags[0] ?? null)?.endpoint).toBe("https://bugs.example.com/tellfix/ingest");
  });

  it("each reach the widget, under the name it reads", async () => {
    expect(await configFor({ projectKey: " pk_live " })).toMatchObject({ projectKey: "pk_live" });
    expect(await configFor({ mode: "mount", mount: "#report-bug" })).toMatchObject({
      trigger: "manual",
      mount: "#report-bug",
    });
    expect(await configFor({ mode: "float", mount: "#report-bug" })).toMatchObject({
      trigger: "floating",
      mount: undefined,
    });
    expect(await configFor({ featureRequests: false })).toMatchObject({ featureRequests: false });
    expect(await configFor({ featureRequests: true })).toMatchObject({ featureRequests: true });
    expect(await configFor({ network: false })).toMatchObject({ network: false });
    expect(await configFor({ network: true })).toMatchObject({ network: true });
    for (const position of choices("position")) expect(await configFor({ position })).toMatchObject({ position });
    for (const theme of choices("theme")) expect(await configFor({ theme })).toMatchObject({ theme });
    for (const level of choices("console"))
      expect(await configFor({ console: level })).toMatchObject({ console: level });
  });

  it("offer every value the widget takes, and only those", () => {
    expect(choices("position")).toEqual(POSITIONS);
    expect(choices("theme")).toEqual(THEMES);
    expect(choices("mode")).toEqual(["float", "mount"]);
    expect(choices("console")).toEqual(["warn", "all"]);
  });

  it("default to what the widget does with no attribute", async () => {
    const config = await configFor({});
    expect(settings.position?.default).toBe(config?.position);
    expect(settings.theme?.default).toBe(config?.theme);
    expect(settings.console?.default).toBe(config?.console);
    expect(settings.featureRequests?.default).toBe(config?.featureRequests);
    expect(settings.network?.default).toBe(config?.network);
    expect(settings.mode?.default).toBe("float");
    expect(config?.trigger).toBe("floating");
  });

  it("cover every setting the widget takes from a loader", async () => {
    // Each of the widget's loader settings, the destination setting that
    // fills it, and the config key readConfig() puts it under.
    const settingFor: Record<Setting, [string, keyof WidgetConfig]> = {
      project: ["projectKey", "projectKey"],
      endpoint: ["endpoint", "endpoint"],
      mode: ["mode", "trigger"],
      mount: ["mount", "mount"],
      position: ["position", "position"],
      theme: ["theme", "theme"],
      "feature-requests": ["featureRequests", "featureRequests"],
      network: ["network", "network"],
      console: ["console", "console"],
    };
    expect(Object.keys(settingFor).toSorted()).toEqual([...SETTINGS].toSorted());
    expect(Object.keys(settings).toSorted()).toEqual(
      Object.values(settingFor)
        .map(([name]) => name)
        .toSorted(),
    );
    const config = await configFor({ mode: "mount", mount: "#x" });
    for (const [, key] of Object.values(settingFor)) expect(config).toHaveProperty(key);
    expect(settings.projectKey?.required).toBe(true);
  });
});

describe("the Segment destination's actions", () => {
  it("waits for window.Tellfix and hands it to the actions", async () => {
    const { deps, api } = segment();
    const client = await destination.initialize({ settings: { projectKey: "pk_test" }, analytics: analytics() }, deps);
    expect(deps.resolveWhen).toHaveBeenCalledTimes(1);
    expect(client).toBe(api);
  });

  it("identifies the user from an identify() call, and forgets them on reset()", async () => {
    const { deps, api } = segment();
    const events = analytics();
    const client = await destination.initialize({ settings: { projectKey: "pk_test" }, analytics: events }, deps);
    const identify = destination.actions.identifyUser;
    const run = (payload: Record<string, unknown>) =>
      identify?.perform(client, { settings: { projectKey: "pk_test" }, payload: payload as never, analytics: events });

    run({ userId: "u_123", email: "maya@example.com", name: "Maya Patel", phone: " " });
    expect(api.identify).toHaveBeenLastCalledWith({ id: "u_123", email: "maya@example.com", name: "Maya Patel" });

    // Traits with nothing the widget shows leave the user it has.
    run({ userId: null, email: undefined });
    expect(api.identify).toHaveBeenCalledTimes(1);

    events.emit("reset");
    expect(api.identify).toHaveBeenLastCalledWith(null);
  });

  it("maps identify() and only identify() by default; report fields are the workspace's to turn on", () => {
    expect(destination.presets).toEqual([
      {
        name: "Identify User",
        subscribe: 'type = "identify"',
        partnerAction: "identifyUser",
        mapping: {
          userId: { "@path": "$.userId" },
          email: { "@path": "$.traits.email" },
          name: { "@path": "$.traits.name" },
          phone: { "@path": "$.traits.phone" },
        },
        type: "automatic",
      },
    ]);
    expect(destination.actions.setFields?.defaultSubscription).toBe('type = "group"');
  });

  it("puts a group's traits on reports as fields, leaving out the empty ones", async () => {
    const { deps, api } = segment();
    const events = analytics();
    const client = await destination.initialize({ settings: { projectKey: "pk_test" }, analytics: events }, deps);
    const run = (fields: Record<string, unknown>) =>
      destination.actions.setFields?.perform(client, {
        settings: { projectKey: "pk_test" },
        payload: { fields } as never,
        analytics: events,
      });

    run({ "Company ID": "g_42", Company: "Acme", Plan: "", Seats: 12, Trial: false, Owner: { id: 1 } });
    expect(api.setFields).toHaveBeenLastCalledWith([
      { label: "Company ID", value: "g_42" },
      { label: "Company", value: "Acme" },
      { label: "Seats", value: "12" },
      { label: "Trial", value: "false" },
    ]);

    run({ Plan: undefined });
    expect(api.setFields).toHaveBeenCalledTimes(1);
  });
});
