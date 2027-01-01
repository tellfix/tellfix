import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { Annotations, Mark, PageComment } from "@tellfix/core";
import { Chooser } from "../../components/Chooser.tsx";
import { CommentOverlay } from "../../components/CommentOverlay.tsx";
import { CommentPins } from "../../components/CommentPins.tsx";
import { Composer } from "../../components/Composer.tsx";
import { FeatureComposer } from "../../components/FeatureComposer.tsx";
import { FixedNotice } from "../../components/FixedNotice.tsx";
import { Launcher } from "../../components/Launcher.tsx";
import { MarkupOverlay } from "../../components/MarkupOverlay.tsx";
import { RecordOverlay } from "../../components/RecordOverlay.tsx";
import { Result } from "../../components/Result.tsx";
import { ErrorStatusPopover } from "../../components/StatusPopover.tsx";
import { VoiceNote } from "../../components/VoiceNote.tsx";
import { pageOf } from "../comment-pins.ts";
import { WidgetI18nContext } from "./context.ts";
import { EN_MESSAGES } from "./en.ts";
import { SUPPORTED_LOCALES } from "./locale.ts";
import { LOCALE_CATALOGS } from "./locales.ts";
import type { WidgetMessages } from "./types.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Every screen in a made-up language whose every word starts with "¤": text
// without it is written into a component, and stays English for everyone.

type Words = string | { readonly [key: string]: Words };
const marked = (words: Words): Words =>
  typeof words === "string"
    ? words.replace(/[^\s{}]+(?![^{]*\})/g, (word) => `¤${word}`)
    : Object.fromEntries(Object.entries(words).map(([key, value]) => [key, marked(value)]));
const PSEUDO = marked(EN_MESSAGES as unknown as Words) as unknown as WidgetMessages;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function render(node: ReactElement): HTMLElement {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root!.render(<WidgetI18nContext value={PSEUDO}>{node}</WidgetI18nContext>));
  return host;
}

const press = (host: HTMLElement, name: string) => {
  const button = [...host.querySelectorAll("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replaceAll("¤", "") === name,
  );
  if (!button) throw new Error(`no "${name}" button`);
  act(() => button.click());
};

/** Words on screen, or read out, that didn't come from the catalog. */
function untranslated(host: HTMLElement): string[] {
  const said: string[] = [];
  for (const el of host.querySelectorAll("*")) {
    if (el.tagName === "STYLE") continue;
    for (const name of ["aria-label", "title", "placeholder", "alt"]) said.push(el.getAttribute(name) ?? "");
    for (const child of el.childNodes) if (child.nodeType === Node.TEXT_NODE) said.push(child.textContent ?? "");
  }
  return said.filter((text) => /(^|[\s(])[A-Za-z]{2,}/.test(text) && !text.includes("¤"));
}

const box = { kind: "box", id: "m1", color: "#ff4d4f", x: 10, y: 10, width: 50, height: 50 } as Mark;
const annotations = {
  show: () => {},
  undo: () => true,
  clear: () => {},
  count: () => 1,
  inView: () => [box],
  remove: () => true,
} as unknown as Annotations;
const noop = () => {};

const recorder = (props: object = {}) => (
  <RecordOverlay
    annotations={annotations}
    onStop={noop}
    onCancel={noop}
    onPauseToggle={noop}
    micActive={() => true}
    onMuteChange={noop}
    maxMs={5000}
    {...props}
  />
);

const SCREENS: [string, () => HTMLElement][] = [
  ["launcher", () => render(<Launcher position="bottom-right" onClick={noop} launcherStyle="pill" />)],
  [
    "load failure",
    () => render(<ErrorStatusPopover position="bottom-right" aboveLauncher onRetry={noop} onDismiss={noop} />),
  ],
  [
    "chooser",
    () =>
      render(
        <Chooser
          position="bottom-right"
          canRecord
          onScreenshot={noop}
          onRecord={noop}
          onFeature={noop}
          onComment={noop}
          onCancel={noop}
        />,
      ),
  ],
  [
    "bug form",
    () => render(<Composer position="bottom-right" onCancel={noop} onSubmit={noop} emailMode="required" showName />),
  ],
  [
    "bug form with a required field of the project's own, sent empty",
    () => {
      const host = render(
        <Composer
          position="bottom-right"
          onCancel={noop}
          onSubmit={noop}
          formFields={[
            { id: "f1", label: "¤Plan", type: "select", options: ["¤Free"], required: true, appliesTo: "both" },
          ]}
        />,
      );
      press(host, " Send");
      expect(host.querySelector('[role="alert"]')?.textContent).toBe("¤Plan ¤is ¤required");
      return host;
    },
  ],
  [
    "bug form, capture failed",
    () =>
      render(<Composer captureFailed onRetryCapture={noop} position="bottom-right" onCancel={noop} onSubmit={noop} />),
  ],
  [
    "feature form",
    () =>
      render(
        <FeatureComposer
          position="bottom-right"
          onScreenshot={noop}
          onRemoveScreenshot={noop}
          onCancel={noop}
          onSubmit={noop}
        />,
      ),
  ],
  [
    "feature form, capture failed",
    () =>
      render(
        <FeatureComposer
          captureFailed
          onRetryCapture={noop}
          position="bottom-right"
          onScreenshot={noop}
          onRemoveScreenshot={noop}
          onCancel={noop}
          onSubmit={noop}
        />,
      ),
  ],
  [
    "result with a link",
    () => render(<Result kind="success" id="1" url="https://a.test/r" position="bottom-right" onClose={noop} />),
  ],
  ["failure", () => render(<Result kind="error" position="bottom-right" onClose={noop} onRetry={noop} />)],
  [
    "fixed notice",
    () => render(<FixedNotice count={2} message={null} position="bottom-right" aboveLauncher onClose={noop} />),
  ],
  ["voice note", () => render(<VoiceNote onChange={noop} />)],
  ["recorded voice note", () => render(<VoiceNote onChange={noop} clip={new Blob(["a"])} />)],
  ["recording bar", () => render(recorder())],
  ["paused recording bar", () => render(recorder({ paused: true, micActive: () => false }))],
  [
    "recording bar, drawing, then discarding",
    () => {
      const host = render(recorder());
      press(host, "Box");
      press(host, "Discard recording");
      return host;
    },
  ],
  ["markup", () => render(<MarkupOverlay screenshotUrl="data:," onDone={noop} onCancel={noop} />)],
  ["markup, waiting", () => render(<MarkupOverlay capturePending onDone={noop} onCancel={noop} />)],
  [
    "markup without a screenshot",
    () => render(<MarkupOverlay captureFailed onRetryCapture={noop} onDone={noop} onCancel={noop} />),
  ],
  [
    "markup with a mark selected and a crop",
    () => {
      const host = render(
        <MarkupOverlay
          screenshotUrl="data:,"
          initialMarks={[box]}
          initialCrop={{ x: 0, y: 0, width: 90, height: 90 }}
          onDone={noop}
          onCancel={noop}
        />,
      );
      press(host, "Box 1");
      return host;
    },
  ],
  [
    "comment picker",
    () => render(<CommentOverlay onPick={() => null} onUnpick={noop} onSubmit={noop} onCancel={noop} />),
  ],
  [
    "comment picker after two comments",
    () => render(<CommentOverlay sent={2} onPick={() => null} onUnpick={noop} onSubmit={noop} onCancel={noop} />),
  ],
  [
    "comment form",
    () => {
      const target = document.body.appendChild(document.createElement("p"));
      const host = render(
        <CommentOverlay
          onPick={() => ({ element: 'button "¤"' }) as PageComment}
          onUnpick={noop}
          onSubmit={noop}
          onCancel={noop}
        />,
      );
      act(() => target.click());
      expect(host.querySelector('[role="dialog"]')).not.toBeNull();
      return host;
    },
  ],
  [
    "comment pin",
    () => {
      const target = document.body.appendChild(document.createElement("p"));
      target.getBoundingClientRect = () => DOMRect.fromRect({ x: 50, y: 50, width: 90, height: 20 });
      const comment = { element: 'button "¤"' } as PageComment;
      const host = render(
        <CommentPins pins={[{ id: "p1", text: "¤", page: pageOf(), element: target, comment }]} onRemove={noop} />,
      );
      press(host, "Comment 1: ");
      return host;
    },
  ],
];

describe("every screen speaks the project's language", () => {
  it.each(SCREENS)("%s", (_name, show) => {
    expect(untranslated(show())).toEqual([]);
  });
});

describe("the catalogs", () => {
  const flat = (words: object): Record<string, string> =>
    Object.fromEntries(
      Object.entries(words).flatMap(([key, value]) =>
        typeof value === "string"
          ? [[key, value]]
          : Object.entries(value as object).map(([k, v]) => [`${key}.${k}`, v]),
      ),
    );
  const slots = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();

  it.each(SUPPORTED_LOCALES)("%s has every message, with the same placeholders as English", (locale) => {
    const words = flat(LOCALE_CATALOGS[locale]);
    for (const [key, english] of Object.entries(flat(EN_MESSAGES))) {
      expect(words[key]?.trim(), key).toBeTruthy();
      expect(slots(words[key]!), key).toEqual(slots(english));
    }
  });
});
