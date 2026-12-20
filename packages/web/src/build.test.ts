import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  componentNames,
  nameComponents,
  NAMES_LOADER,
  type NextConfigLike,
  tellfixNames,
  withTellfixNames,
} from "./build.ts";
import tellfixNamesLoader from "./names-loader.ts";

/** Runs `code` as a module body and returns what it binds to `names`. */
type Bound = { displayName?: unknown } | null | undefined;
function run(code: string, names: string[]): Record<string, Bound> {
  const body = code.replace(/^export (default )?/gm, "");
  return runInNewContext(`"use strict";\n${body}\n;({ ${names.join(", ")} })`);
}

describe("componentNames", () => {
  it("finds the components a module declares at its top level", () => {
    const code = [
      "export default function SettingsPage() {}",
      "export async function Profile() {}",
      "function BillingCard<T>(props: T) {}",
      "export const SaveButton = () => null;",
      "const Card: FC<Props> = (props) => null;",
      "export const Field = memo(function Field() {});",
      "let Input = forwardRef(() => null);",
      "export default class Legacy extends Component {}",
      "export abstract class Base {}",
    ].join("\n");
    expect(componentNames(code)).toEqual([
      "SettingsPage",
      "Profile",
      "BillingCard",
      "SaveButton",
      "Card",
      "Field",
      "Input",
      "Legacy",
      "Base",
    ]);
  });

  it("leaves out lowercase names, types and anything nested", () => {
    const code = [
      "function useThing() {}",
      "export type Props = { a: string };",
      "export interface State {}",
      "export enum Color { Red }",
      "export const enum Mode { A }",
      "declare function Global(): void;",
      "function Outer() {",
      "  function Inner() {}",
      "}",
    ].join("\n");
    expect(componentNames(code)).toEqual(["Outer"]);
  });

  it("names a component once, however often it is declared (TypeScript overloads)", () => {
    expect(componentNames("export function A1(a: string): void;\nexport function A1(a: any) {}")).toEqual(["A1"]);
  });
});

describe("nameComponents", () => {
  it("gives each component its name as a string, which a minifier keeps", () => {
    const code = "export function SaveButton() { return null; }\nexport const Card = () => null;\n";
    const named = nameComponents(code, "/app/src/Card.tsx") as string;
    expect(named.startsWith(code)).toBe(true);
    const { SaveButton, Card } = run(named, ["SaveButton", "Card"]);
    expect(SaveButton?.displayName).toBe("SaveButton");
    expect(Card?.displayName).toBe("Card");
  });

  it("names memo and forwardRef objects, and keeps a displayName already set", () => {
    const code = [
      "const Field = { $$typeof: Symbol.for('react.memo'), type() {} };",
      "function Named() {}",
      "Named.displayName = 'Mine';",
    ].join("\n");
    const { Field, Named } = run(nameComponents(code, "a.jsx") as string, ["Field", "Named"]);
    expect(Field?.displayName).toBe("Field");
    expect(Named?.displayName).toBe("Mine");
  });

  it("leaves an element alone: React freezes it in development", () => {
    const code = "const Spinner = Object.freeze({ $$typeof: Symbol.for('react.transitional.element'), props: {} });";
    const { Spinner } = run(nameComponents(code, "a.tsx") as string, ["Spinner"]);
    expect(Spinner?.displayName).toBeUndefined();
  });

  it("on a page with a data function, names only what the page exports", () => {
    const code = [
      "import { Pool } from 'pg';",
      "const DB = new Pool();",
      "function Row() { return null; }",
      "export default function Orders() { return null; }",
      "export async function getServerSideProps() { return { props: { rows: await DB.query('x') } }; }",
    ].join("\n");
    expect(componentNames(code)).toEqual(["Orders"]);
    expect(nameComponents(code, "/app/pages/orders.tsx")).not.toMatch(/\bDB\b.*displayName|\bRow\b.*displayName/);
  });

  it("leaves plain objects, strings and unset bindings as they are", () => {
    const code = "const Config = { a: 1 };\nconst API_URL = 'x';\nconst Title = 'Hi';\nlet Later;\nconst Empty = null;";
    const { Config, Later, Empty } = run(nameComponents(code, "a.tsx") as string, ["Config", "Later", "Empty"]);
    expect(Object.keys(Config ?? {})).toEqual(["a"]);
    expect(Later).toBeUndefined();
    expect(Empty).toBeNull();
  });

  it("does not throw on a name declared only inside a block", () => {
    const code = "if (true) {\nfunction Hidden() {}\n}";
    expect(() => run(nameComponents(code, "a.tsx") as string, [])).not.toThrow();
  });

  it("keeps every original line where it was, so the source map holds", () => {
    const code = "import x from 'y';\nexport function A() {}";
    const named = nameComponents(code, "a.tsx") as string;
    expect(named.split("\n").slice(0, 2)).toEqual(code.split("\n"));
  });

  it("skips node_modules, other file types, server actions and files with no component", () => {
    const component = "export function A() {}";
    expect(nameComponents(component, "/app/node_modules/lib/a.jsx")).toBeUndefined();
    expect(nameComponents(component, "/app/src/a.ts")).toBeUndefined();
    expect(nameComponents(component, "/app/src/a.css")).toBeUndefined();
    expect(nameComponents(`// actions\n"use server";\n${component}`, "/app/a.tsx")).toBeUndefined();
    expect(nameComponents("export const a = 1;", "/app/a.tsx")).toBeUndefined();
  });

  it("reads the path without its query, and takes an include pattern", () => {
    expect(nameComponents("function A() {}", "/app/a.tsx?v=123")).toBeDefined();
    expect(nameComponents("function A() {}", "/app/a.js", /\.js$/)).toBeDefined();
  });
});

describe("the names loader", () => {
  it("names components in the file webpack hands it, and passes anything else through", () => {
    const code = "export function A() {}";
    expect(tellfixNamesLoader.call({ resourcePath: "/app/a.tsx" }, code)).toContain('A.displayName = "A"');
    expect(tellfixNamesLoader.call({ resourcePath: "/app/node_modules/x/a.tsx" }, code)).toBe(code);
  });
});

describe("withTellfixNames", () => {
  it("adds the loader to Turbopack for the browser build of a production build, beside rules of yours", () => {
    const mine = { loaders: ["@svgr/webpack"], as: "*.js" };
    const config = withTellfixNames<{ reactStrictMode: boolean; turbopack: { rules: Record<string, unknown> } }>({
      reactStrictMode: true,
      turbopack: { rules: { "*.svg": mine, "*.tsx": mine } },
    });
    const rule = { loaders: [NAMES_LOADER], condition: { all: ["production", "browser", { not: "foreign" }] } };
    expect(config.reactStrictMode).toBe(true);
    expect(config.turbopack?.rules).toEqual({ "*.svg": mine, "*.tsx": [mine, rule], "*.jsx": [rule] });
  });

  it("turns a shorthand list of loaders into a rule, so it is not mixed with ours", () => {
    const config = withTellfixNames({ turbopack: { rules: { "*.tsx": ["my-loader", { loader: "other" }] } } });
    expect(config.turbopack?.rules?.["*.tsx"]).toEqual([
      { loaders: ["my-loader", { loader: "other" }] },
      { loaders: [NAMES_LOADER], condition: { all: ["production", "browser", { not: "foreign" }] } },
    ]);
  });

  it("wraps a config written as a function of the phase", async () => {
    const config = withTellfixNames(
      async (phase: string): Promise<NextConfigLike & { basePath: string }> => ({ basePath: `/${phase}` }),
    );
    const resolved = await config("app");
    expect(resolved.basePath).toBe("/app");
    expect(Object.keys(resolved.turbopack?.rules ?? {})).toEqual(["*.jsx", "*.tsx"]);
  });

  it("works with no config at all", () => {
    expect(Object.keys(withTellfixNames().turbopack?.rules ?? {})).toEqual(["*.jsx", "*.tsx"]);
  });

  it("adds the loader to webpack for the client build only, then runs your webpack function", () => {
    const seen: unknown[] = [];
    const config = withTellfixNames({
      webpack: (webpackConfig: object, context: object) => {
        seen.push(context);
        return webpackConfig;
      },
    });
    const webpack = config.webpack as (config: object, context: object) => { module?: { rules: { use: unknown }[] } };
    const client = webpack({ module: { rules: [] } }, { dev: false, isServer: false });
    expect(client.module?.rules).toHaveLength(1);
    expect(client.module?.rules[0]?.use).toEqual([{ loader: NAMES_LOADER }]);
    expect(webpack({}, { dev: false, isServer: true })).toEqual({});
    expect(webpack({}, { dev: true, isServer: false })).toEqual({});
    expect(seen).toHaveLength(3);
  });
});

describe("tellfixNames, in a real Vite build", () => {
  const app = [
    "export function SettingsPage() { return BillingCard(); }",
    "function BillingCard() { return SaveButton; }",
    "const SaveButton = () => null;",
  ].join("\n");

  type Output = { output: { code?: string }[] };

  async function build(plugins: unknown[]): Promise<string> {
    const { build } = await import("vite");
    const dir = mkdtempSync(join(tmpdir(), "tellfix-names-"));
    try {
      const entry = join(dir, "App.tsx");
      writeFileSync(entry, app);
      const result = (await build({
        root: dir,
        logLevel: "silent",
        configFile: false,
        plugins: plugins as never,
        build: { write: false, minify: true, lib: { entry, formats: ["es"], fileName: "app" } },
      })) as Output | Output[];
      return (Array.isArray(result) ? result : [result])
        .flatMap((out) => out.output)
        .map((chunk) => chunk.code ?? "")
        .join("\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("keeps the names a minified build would lose", async () => {
    const plain = await build([]);
    expect(plain).not.toContain('"BillingCard"');
    const named = await build([tellfixNames()]);
    for (const name of ["SettingsPage", "BillingCard", "SaveButton"]) expect(named).toContain(`"${name}"`);
  }, 60_000);
});
