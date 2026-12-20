import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as engine from "@tellfix/core";
import * as widgetMarkup from "@tellfix/widget/markup";
import * as widgetUi from "@tellfix/widget/ui";
import * as core from "./core.ts";
import * as markup from "./markup.ts";
import * as ui from "./ui.ts";

type Entry = { types: string; default: string };
const manifest: {
  exports: Record<string, Entry>;
  publishConfig: { exports: Record<string, Entry> };
} = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const source = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

describe("the package's entries", () => {
  it("carry the engine and the screens whole, so nothing needs a second package", () => {
    expect(Object.keys(core).toSorted()).toEqual(Object.keys(engine).toSorted());
    expect(Object.keys(ui).toSorted()).toEqual(Object.keys(widgetUi).toSorted());
    expect(Object.keys(markup).toSorted()).toEqual(Object.keys(widgetMarkup).toSorted());
  });

  it("are the same from source and once published", () => {
    const built = Object.entries(manifest.exports).map(([entry, { default: file }]) => [
      entry,
      file.replace("./src/", "./dist/").replace(/\.tsx?$/, ".js"),
    ]);
    expect(Object.entries(manifest.publishConfig.exports).map(([entry, { default: file }]) => [entry, file])).toEqual(
      built,
    );
    for (const { default: file } of Object.values(manifest.exports)) expect(() => source(`.${file}`)).not.toThrow();
  });

  it("mark the React entry as a client boundary, for a Next.js server component to render", () => {
    const firstStatement = source("./react.tsx")
      .split("\n")
      .find((line) => line.trim() !== "" && !line.startsWith("//"));
    expect(firstStatement).toBe('"use client";');
  });
});
