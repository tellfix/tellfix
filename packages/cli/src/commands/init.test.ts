import type { Project } from "@tellfix/shared";
import { describe, expect, it } from "vitest";

import { EXIT } from "../errors.ts";
import { detect, installCommand, packageManagerFor } from "../init/detect.ts";
import { run } from "../run.ts";
import { fakeIo, loggedIn, type Answer, type Call, type FakeIo } from "../test/fake-io.ts";

const CWD = "/work/shop";
const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";

function project(id: string, name: string, key: Project["key"]): Project {
  return {
    id,
    name,
    key,
    allowedOrigins: [],
    allowedApps: [],
    team: { id: "t1", name: "Acme", role: "owner" },
    createdAt: "2026-11-01T09:00:00.000Z",
    aiKey: false,
    emailCapture: "off",
    nameCapture: false,
    sendReceiptEmail: false,
    sendResolutionEmail: false,
    replyToEmail: null,
    showFixedNotice: false,
    resolutionMessage: null,
    teamAlertEmails: [],
    portalEnabled: false,
    portalSlug: null,
    portalShowDeclined: false,
    portalAllowSubmissions: false,
    portalAllowComments: false,
  };
}

const SHOP = project(P1, "Shop", "pk_shop");
const BLOG = project(P2, "Blog", "pk_blog");

function tellfix(projects: Project[]) {
  const created: Project[] = [];
  return (call: Call): Answer => {
    if (call.headers.authorization !== "Bearer tfx_saved") return { status: 401, body: { error: "Unauthorized" } };
    if (call.method === "POST" && call.path === "/api/projects") {
      const body = call.body as { name: string };
      const made = project(P1, body.name, `pk_${body.name.toLowerCase().replaceAll(/[^a-z0-9]/g, "")}`);
      created.push(made);
      return { status: 201, body: made };
    }
    // The list leaves the key out, as it may: init fetches the project for it.
    if (call.path === "/api/projects") return { status: 200, body: projects.map((p) => ({ ...p, key: undefined })) };
    const one = [...projects, ...created].find((p) => call.path === `/api/projects/${p.id}`);
    if (one) return { status: 200, body: one };
    return { status: 404, body: { error: "Not found" } };
  };
}

/** A logged-in machine whose current folder holds `files`. */
function app(files: Record<string, string>, projects: Project[] = [SHOP], url?: string): FakeIo {
  const io = loggedIn(fakeIo(tellfix(projects)), url);
  for (const [path, text] of Object.entries(files)) io.disk.set(`${CWD}/${path}`, text);
  return io;
}

const pkg = (deps: Record<string, string>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ name: "shop", dependencies: deps, ...extra });

const LAYOUT = `import type { Metadata } from "next";
import "./globals.css";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
      </body>
    </html>
  );
}
`;

const VITE_MAIN = `import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
`;

describe("tellfix init", () => {
  it("adds <Tellfix /> to a Next.js root layout, shows the diff, and prints the lockfile's install command", async () => {
    const io = app({
      "package.json": pkg({ next: "16.0.0", react: "19.0.0" }),
      "pnpm-lock.yaml": "",
      "app/layout.tsx": LAYOUT,
    });
    expect(await run(["init", "--yes"], io)).toBe(EXIT.ok);
    expect(io.disk.get(`${CWD}/app/layout.tsx`)).toBe(`import type { Metadata } from "next";
import "./globals.css";
import { Tellfix } from "@tellfix/web/react";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Tellfix projectKey="pk_shop" />
      </body>
    </html>
  );
}
`);
    expect(io.stdout).toEqual([
      "--- a/app/layout.tsx",
      "+++ b/app/layout.tsx",
      "@@ -1,11 +1,13 @@",
      ' import type { Metadata } from "next";',
      ' import "./globals.css";',
      '+import { Tellfix } from "@tellfix/web/react";',
      " ",
      " export default function RootLayout({ children }: { children: React.ReactNode }) {",
      "   return (",
      '     <html lang="en">',
      "       <body>",
      "         {children}",
      '+        <Tellfix projectKey="pk_shop" />',
      "       </body>",
      "     </html>",
      "   );",
    ]);
    expect(io.stderr).toContain("Now install the package: pnpm add @tellfix/web");
    expect(io.asked).toEqual([]);
  });

  it("makes pages/_app.tsx for a Next.js Pages Router app that has none", async () => {
    const io = app({
      "package.json": pkg({ next: "15.0.0" }),
      "tsconfig.json": "{}",
      "pages/index.tsx": "export default () => null",
    });
    expect(await run(["init", "-y"], io)).toBe(EXIT.ok);
    const made = io.disk.get(`${CWD}/pages/_app.tsx`);
    expect(made).toContain('import type { AppProps } from "next/app";');
    expect(made).toContain("export default function App({ Component, pageProps }: AppProps) {");
    expect(made).toContain('      <Tellfix projectKey="pk_shop" />');
    expect(io.stdout[0]).toBe("--- /dev/null");
    expect(io.stderr).toContain("Now install the package: npm install @tellfix/web");
  });

  it("puts the component beside the page in an existing _app", async () => {
    const io = app({
      "package.json": pkg({ next: "15.0.0" }),
      "yarn.lock": "",
      "pages/_app.jsx":
        "import '../styles.css'\n\nexport default function App({ Component, pageProps }) {\n  return <Component {...pageProps} />\n}\n",
    });
    expect(await run(["init", "--yes"], io)).toBe(EXIT.ok);
    expect(io.disk.get(`${CWD}/pages/_app.jsx`)).toBe(
      "import '../styles.css'\nimport { Tellfix } from '@tellfix/web/react'\n\nexport default function App({ Component, pageProps }) {\n  return <><Component {...pageProps} /><Tellfix projectKey=\"pk_shop\" /></>\n}\n",
    );
    expect(io.stderr).toContain("Now install the package: yarn add @tellfix/web");
  });

  it("wraps <App /> in a Vite React entry, keeping its quotes and lack of semicolons", async () => {
    const io = app({
      "package.json": pkg({ react: "19.0.0", "react-dom": "19.0.0", vite: "7.0.0" }),
      "bun.lock": "",
      "src/main.tsx": VITE_MAIN,
    });
    expect(await run(["init", "--yes"], io)).toBe(EXIT.ok);
    const after = io.disk.get(`${CWD}/src/main.tsx`);
    expect(after).toContain("import App from './App.tsx'\nimport { Tellfix } from '@tellfix/web/react'\n");
    expect(after).toContain('    <><App /><Tellfix projectKey="pk_shop" /></>\n');
    expect(io.stderr).toContain("Now install the package: bun add @tellfix/web");
  });

  it("calls init() in a React entry with no <App />, and in a Vue app's main.ts", async () => {
    const router = app({
      "package.json": pkg({ react: "19.0.0", "react-dom": "19.0.0" }),
      "src/main.tsx":
        'import { createRoot } from "react-dom/client";\nimport { router } from "./router";\n\ncreateRoot(root).render(<RouterProvider router={router} />);\n',
    });
    expect(await run(["init", "--yes"], router)).toBe(EXIT.ok);
    expect(router.disk.get(`${CWD}/src/main.tsx`)).toBe(
      'import { createRoot } from "react-dom/client";\nimport { router } from "./router";\nimport { init } from "@tellfix/web";\n\ninit({ projectKey: "pk_shop" });\n\ncreateRoot(root).render(<RouterProvider router={router} />);\n',
    );

    const vue = app({
      "package.json": pkg({ vue: "3.5.0", vite: "7.0.0" }),
      "src/main.ts": "import { createApp } from 'vue'\nimport App from './App.vue'\n\ncreateApp(App).mount('#app')\n",
    });
    expect(await run(["init", "--yes"], vue)).toBe(EXIT.ok);
    expect(vue.disk.get(`${CWD}/src/main.ts`)).toBe(
      "import { createApp } from 'vue'\nimport App from './App.vue'\nimport { init } from '@tellfix/web'\n\ninit({ projectKey: 'pk_shop' })\n\ncreateApp(App).mount('#app')\n",
    );
    expect(vue.stderr[0]).toBe("Vue: changing src/main.ts for Shop");
  });

  it("adds after the last import, not after a line that starts with import.meta", async () => {
    const io = app({
      "package.json": pkg({ vite: "7.0.0" }),
      "src/main.ts": 'import "./style.css";\nimport.meta.hot?.accept("./x.ts");\n',
    });
    expect(await run(["init", "--yes"], io)).toBe(EXIT.ok);
    expect(io.disk.get(`${CWD}/src/main.ts`)).toBe(
      'import "./style.css";\nimport { init } from "@tellfix/web";\n\ninit({ projectKey: "pk_shop" });\nimport.meta.hot?.accept("./x.ts");\n',
    );
  });

  it("puts the script tag before </body> in a plain HTML site, with no install", async () => {
    const io = app({ "index.html": "<!doctype html>\n<html>\n  <body>\n    <h1>Hi</h1>\n  </body>\n</html>\n" });
    expect(await run(["init", "--yes"], io)).toBe(EXIT.ok);
    expect(io.disk.get(`${CWD}/index.html`)).toBe(
      '<!doctype html>\n<html>\n  <body>\n    <h1>Hi</h1>\n    <script src="https://app.tellfix.app/widget.js" data-project="pk_shop" data-endpoint="https://app.tellfix.app/ingest"></script>\n  </body>\n</html>\n',
    );
    expect(io.stderr.some((line) => line.includes("install the package"))).toBe(false);
  });

  it("sends a self-hosted server's reports to that server", async () => {
    const io = app(
      { "package.json": pkg({ vite: "7.0.0" }), "src/main.ts": 'import "./style.css";\n' },
      [SHOP],
      "https://tellfix.example.com",
    );
    io.disk.set(
      "/home/dana/.config/tellfix/credentials.json",
      JSON.stringify({
        current: "https://tellfix.example.com",
        hosts: { "https://tellfix.example.com": { token: "tfx_saved" } },
      }),
    );
    expect(await run(["init", "--yes"], io)).toBe(EXIT.ok);
    expect(io.disk.get(`${CWD}/src/main.ts`)).toContain(
      'init({ projectKey: "pk_shop", endpoint: "https://tellfix.example.com/ingest" });',
    );
  });

  it("prints the snippet with the key filled in for a framework it does not edit", async () => {
    const io = app({ "package.json": pkg({ nuxt: "4.0.0" }), "pnpm-lock.yaml": "" });
    expect(await run(["init"], io)).toBe(EXIT.ok);
    expect(io.stdout).toEqual(['import { init } from "@tellfix/web";', "", 'init({ projectKey: "pk_shop" });']);
    expect(io.stderr).toEqual([
      "Nuxt is not one tellfix init edits by itself.",
      "Paste this where the app starts:",
      "Then install the package: pnpm add @tellfix/web",
      "The guide: https://tellfix.app/install/nuxt",
    ]);
    expect([...io.disk.keys()].filter((path) => path.startsWith(CWD))).toEqual([
      `${CWD}/package.json`,
      `${CWD}/pnpm-lock.yaml`,
    ]);
  });

  it("prints the script tag in a folder with no app, and the snippet when the anchor is missing", async () => {
    const empty = app({});
    expect(await run(["init"], empty)).toBe(EXIT.ok);
    expect(empty.stdout).toEqual([
      '<script src="https://app.tellfix.app/widget.js" data-project="pk_shop" data-endpoint="https://app.tellfix.app/ingest"></script>',
    ]);

    const odd = app({
      "package.json": pkg({ next: "16.0.0" }),
      "app/layout.tsx": "export default function L({ children }) { return children }\n",
    });
    expect(await run(["init", "--yes"], odd)).toBe(EXIT.ok);
    expect(odd.stderr[0]).toBe("Could not edit it safely: app/layout.tsx has no </body>.");
    expect(odd.stdout).toEqual([
      'import { Tellfix } from "@tellfix/web/react";',
      "",
      '<Tellfix projectKey="pk_shop" />',
    ]);
    expect(odd.stderr).toContain("The guide: https://tellfix.app/install/nextjs");
  });

  it("leaves a file that already loads Tellfix alone", async () => {
    const io = app({
      "package.json": pkg({ vite: "7.0.0" }),
      "src/main.ts": 'import { init } from "@tellfix/web";\ninit({ projectKey: "pk_old" });\n',
    });
    expect(await run(["init", "--yes"], io)).toBe(EXIT.ok);
    expect(io.stderr).toEqual(["src/main.ts already loads Tellfix: nothing to do."]);
    expect(io.disk.get(`${CWD}/src/main.ts`)).toContain("pk_old");
  });

  it("asks before writing at a terminal, and writes nothing on no", async () => {
    const yes = app({ "index.html": "<body></body>" });
    yes.interactive = true;
    yes.answers = ["y"];
    expect(await run(["init"], yes)).toBe(EXIT.ok);
    expect(yes.asked).toEqual(["Write this change? [y/N] "]);
    expect(yes.disk.get(`${CWD}/index.html`)).toContain("data-project");

    const no = app({ "index.html": "<body></body>" });
    no.interactive = true;
    no.answers = [""];
    expect(await run(["init"], no)).toBe(EXIT.ok);
    expect(no.disk.get(`${CWD}/index.html`)).toBe("<body></body>");
    expect(no.stderr.at(-1)).toBe("Nothing written.");
  });

  it("never prompts without a terminal: shows the diff and needs --yes to write", async () => {
    const io = app({ "index.html": "<body></body>" });
    expect(await run(["init"], io)).toBe(EXIT.usage);
    expect(io.stdout[0]).toBe("--- a/index.html");
    expect(io.stderr.at(-2)).toBe("error: Nothing written: confirm the change with --yes");
    expect(io.asked).toEqual([]);
    expect(io.disk.get(`${CWD}/index.html`)).toBe("<body></body>");
  });

  it("writes nothing on --dry-run, and reports what it found as JSON", async () => {
    const io = app({
      "package.json": pkg({ vite: "7.0.0" }),
      "package-lock.json": "{}",
      "src/main.js": "console.log(1);\n",
    });
    expect(await run(["init", "--dry-run", "--json"], io)).toBe(EXIT.ok);
    expect(io.disk.get(`${CWD}/src/main.js`)).toBe("console.log(1);\n");
    const result = JSON.parse(io.stdout.join("\n"));
    expect(result).toMatchObject({
      framework: "Vite",
      packageManager: "npm",
      project: { id: P1, name: "Shop" },
      file: "src/main.js",
      created: false,
      written: false,
      install: "npm install @tellfix/web",
    });
    expect(result.diff).toContain('+init({ projectKey: "pk_shop" });');
  });

  it("takes the project from --project, and asks which at a terminal when there are several", async () => {
    const named = app({ "index.html": "<body></body>" }, [SHOP, BLOG]);
    expect(await run(["init", "--yes", "--project", "blog"], named)).toBe(EXIT.ok);
    expect(named.disk.get(`${CWD}/index.html`)).toContain('data-project="pk_blog"');

    const picked = app({ "index.html": "<body></body>" }, [SHOP, BLOG]);
    picked.interactive = true;
    picked.answers = ["2", "yes"];
    expect(await run(["init"], picked)).toBe(EXIT.ok);
    expect(picked.stderr.slice(0, 3)).toEqual([
      "Which project should the widget report to?",
      "  1. Shop (Acme)",
      "  2. Blog (Acme)",
    ]);
    expect(picked.disk.get(`${CWD}/index.html`)).toContain('data-project="pk_blog"');

    const unsure = app({ "index.html": "<body></body>" }, [SHOP, BLOG]);
    unsure.interactive = true;
    expect(await run(["init", "--yes"], unsure)).toBe(EXIT.usage);
    expect(unsure.asked).toEqual([]);
    expect(unsure.stderr[0]).toBe("error: Which project? This account has more than one");
  });

  it("creates a project inline at an interactive terminal when the account has none, defaulting to package.json name", async () => {
    const io = app(
      {
        "package.json": pkg({ vite: "7.0.0" }, { name: "acme-shop" }),
        "src/main.ts": 'import "./style.css";\n',
      },
      [],
    );
    io.interactive = true;
    io.answers = ["", "", "y"];
    expect(await run(["init"], io)).toBe(EXIT.ok);
    expect(io.asked).toEqual(["Create one now? [Y/n] ", "Project name [acme-shop]: ", "Write this change? [y/N] "]);
    expect(io.calls.some((call) => call.method === "POST" && call.path === "/api/projects")).toBe(true);
    expect(io.calls.find((call) => call.method === "POST")?.body).toEqual({ name: "acme-shop" });
    expect(io.disk.get(`${CWD}/src/main.ts`)).toContain('init({ projectKey: "pk_acmeshop" });');
    expect(io.stderr).toContain(`Created project acme-shop (${P1}).`);
  });

  it("never prompts to create a project with --dry-run or --yes at a terminal", async () => {
    for (const flag of ["--dry-run", "--yes"]) {
      const io = app({ "index.html": "<body></body>" }, []);
      io.interactive = true;
      io.answers = ["y", "Shop"];
      expect(await run(["init", flag], io)).toBe(EXIT.failure);
      expect(io.asked).toEqual([]);
      expect(io.calls.map((call) => call.method)).toEqual(["GET"]);
      expect(io.stderr.at(-1)).toContain("tellfix project create");
    }
  });

  it("defaults the inline project name to the folder name without package.json, and lets the user override it", async () => {
    const io = app({ "index.html": "<body></body>" }, []);
    io.interactive = true;
    io.answers = ["y", "My Store", "y"];
    expect(await run(["init"], io)).toBe(EXIT.ok);
    expect(io.asked).toEqual(["Create one now? [Y/n] ", "Project name [shop]: ", "Write this change? [y/N] "]);
    expect(io.calls.find((call) => call.method === "POST")?.body).toEqual({ name: "My Store" });
    expect(io.disk.get(`${CWD}/index.html`)).toContain('data-project="pk_mystore"');
  });

  it("exits non-zero with project create hint and client.url when declining inline creation, non-interactive, or --json", async () => {
    const declined = app({ "index.html": "<body></body>" }, [], "https://tellfix.example.com");
    declined.interactive = true;
    declined.answers = ["n"];
    expect(await run(["init"], declined)).toBe(EXIT.failure);
    expect(declined.stderr.at(-2)).toBe("error: This account has no projects yet");
    expect(declined.stderr.at(-1)).toContain("tellfix project create <name>");
    expect(declined.stderr.at(-1)).toContain("https://tellfix.example.com");

    const nonInteractive = app({ "index.html": "<body></body>" }, [], "https://tellfix.example.com");
    expect(await run(["init", "--yes"], nonInteractive)).toBe(EXIT.failure);
    expect(nonInteractive.asked).toEqual([]);
    expect(nonInteractive.stderr[0]).toBe("error: This account has no projects yet");
    expect(nonInteractive.stderr[1]).toContain("tellfix project create <name>");
    expect(nonInteractive.stderr[1]).toContain("https://tellfix.example.com");

    const jsonMode = app({ "index.html": "<body></body>" }, []);
    jsonMode.interactive = true;
    expect(await run(["init", "--json", "--yes"], jsonMode)).toBe(EXIT.failure);
    expect(jsonMode.asked).toEqual([]);
    expect(jsonMode.stdout).toEqual([]);
    expect(jsonMode.stderr[1]).toContain("tellfix project create <name>");
    expect(jsonMode.stderr[1]).toContain("https://app.tellfix.app");
  });

  it("needs a login, and takes no arguments", async () => {
    const io = fakeIo();
    io.disk.set(`${CWD}/index.html`, "<body></body>");
    expect(await run(["init", "--yes"], io)).toBe(EXIT.auth);
    expect(await run(["init", "app"], app({}))).toBe(EXIT.usage);
    expect(await run(["init", "--yes", "--dry-run"], app({}))).toBe(EXIT.usage);
  });
});

describe("detect", () => {
  it("names the package manager from packageManager, then the nearest lockfile up the tree", async () => {
    const io = fakeIo();
    expect(await packageManagerFor(io, CWD, { packageManager: "yarn@4.1.0" })).toBe("yarn");
    expect(await packageManagerFor(io, CWD, {})).toBe("npm");
    io.disk.set("/work/pnpm-lock.yaml", "");
    expect(await packageManagerFor(io, CWD, {})).toBe("pnpm");
    io.disk.set(`${CWD}/bun.lockb`, "");
    expect(await packageManagerFor(io, CWD, null)).toBe("bun");
    expect(installCommand("pnpm")).toBe("pnpm add @tellfix/web");
    expect(installCommand("npm")).toBe("npm install @tellfix/web");
  });

  it("tells the frameworks apart", async () => {
    const setupOf = async (files: Record<string, string>) => {
      const io = fakeIo();
      for (const [path, text] of Object.entries(files)) io.disk.set(`${CWD}/${path}`, text);
      return (await detect(io, CWD)).setup;
    };
    expect(
      await setupOf({ "package.json": pkg({ next: "1" }), "src/app/layout.jsx": "", "pages/_app.tsx": "" }),
    ).toMatchObject({
      kind: "next-app",
      file: "src/app/layout.jsx",
    });
    expect(await setupOf({ "package.json": pkg({ next: "1" }), "src/pages/_app.js": "" })).toMatchObject({
      kind: "next-pages",
      file: "src/pages/_app.js",
      typescript: false,
    });
    expect(await setupOf({ "package.json": pkg({ next: "1" }) })).toMatchObject({
      kind: "manual",
      guide: "https://tellfix.app/install/nextjs",
    });
    expect(
      await setupOf({
        "package.json": pkg({ react: "1", "react-dom": "1" }),
        "src/index.js": "",
        "src/main.jsx": "<App />",
      }),
    ).toMatchObject({
      kind: "react",
      file: "src/main.jsx",
    });
    expect(await setupOf({ "package.json": pkg({ "@sveltejs/kit": "2", svelte: "5" }) })).toMatchObject({
      kind: "manual",
      name: "SvelteKit",
    });
    expect(
      await setupOf({
        "package.json": JSON.stringify({ devDependencies: { svelte: "5", vite: "7" } }),
        "src/main.ts": "",
      }),
    ).toMatchObject({
      kind: "bundled",
      name: "Svelte",
    });
    expect(await setupOf({ "package.json": pkg({ express: "5" }), "index.html": "" })).toMatchObject({ kind: "html" });
    expect(await setupOf({ "package.json": "not json" })).toMatchObject({ kind: "manual", snippet: "tag" });
  });
});
