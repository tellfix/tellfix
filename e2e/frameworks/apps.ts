// One small app per way of installing Tellfix that the install guides show
// (tellfix.app/install), each written the way its guide says to: from npm as
// `@tellfix/web` (its /react, /vue, /svelte or /angular entry in those
// frameworks), or as the script tag. frameworks.spec.ts installs, builds
// and serves every one, and sends a report from it.

export interface FrameworkApp {
  /** Its folder under apps/. */
  name: string;
  /** The framework, as its guide names it. */
  title: string;
  /** The install guides it follows, by the last part of their path
   *  (tellfix.app/install/<guide>). The site's tests hold every guide to an
   *  app here. */
  guides: string[];
  /** The file that gives Tellfix the project key and the endpoint, written
   *  as the guides' placeholders. The test puts the real ones in its copy. */
  config: string;
  /** What the app's own "Report a bug" button does, as its guide has it:
   *  open the chooser, or go straight to the screenshot. */
  button: "chooser" | "screenshot";
  /** What is on the page once the widget knows the user, for an app that
   *  learns it after loading. The test types and sends faster than that. */
  identified?: string;
  /** The server its production build runs under, as a command in the app's
   *  folder; PORT is set too, for the servers that read it. */
  start?: (port: number) => string[];
  /** Or the folder of files its build leaves, which the test serves itself. */
  files?: string;
}

/** The npm registry as it was at this moment is what every app is installed
 *  from (`npm install --before`). The versions the apps pin were current
 *  then, and nothing published since gets in, theirs or a dependency's of
 *  theirs, so a run today and a run next month build the same apps. Pinning
 *  a newer version needs a newer moment here. */
export const REGISTRY_AS_OF = "2026-12-08T12:00:00Z";

const vitePreview = (port: number) => ["vite", "preview", "--strictPort", "--port", String(port)];

export const APPS: FrameworkApp[] = [
  {
    name: "react",
    title: "React",
    guides: ["react"],
    config: "src/feedback.tsx",
    button: "chooser",
    start: vitePreview,
  },
  {
    name: "nextjs",
    title: "Next.js",
    guides: ["nextjs"],
    config: "app/layout.tsx",
    button: "chooser",
    start: (port) => ["next", "start", "--port", String(port)],
  },
  {
    name: "react-router",
    title: "React Router",
    guides: ["react-router"],
    config: "app/root.tsx",
    button: "chooser",
    start: () => ["react-router-serve", "./build/server/index.js"],
  },
  { name: "vue", title: "Vue", guides: ["vue"], config: "src/App.vue", button: "chooser", start: vitePreview },
  {
    name: "nuxt",
    title: "Nuxt",
    guides: ["nuxt"],
    config: "app/app.vue",
    button: "chooser",
    start: () => ["node", ".output/server/index.mjs"],
  },
  {
    name: "sveltekit",
    title: "SvelteKit",
    guides: ["sveltekit"],
    config: "src/routes/+layout.svelte",
    button: "chooser",
    start: vitePreview,
  },
  {
    name: "astro",
    title: "Astro",
    guides: ["astro"],
    config: "src/layouts/Layout.astro",
    button: "chooser",
    // A static site. Not `astro preview`: started by a coding agent it leaves
    // a server running in the background, which outlives the test.
    files: "dist",
  },
  {
    name: "angular",
    title: "Angular",
    guides: ["angular"],
    config: "src/app/app.config.ts",
    button: "screenshot",
    files: "dist/angular/browser",
  },
  // init() with no framework: "From npm, in a bundled app" on the plain HTML guide.
  {
    name: "vanilla",
    title: "Plain TypeScript",
    guides: ["html"],
    config: "src/main.ts",
    button: "chooser",
    start: vitePreview,
  },
  // No guide of its own: a flow the app builds from the package's other
  // entries (/core, /ui, /markup), which the apps above never import.
  {
    name: "custom-ui",
    title: "Custom UI",
    guides: [],
    config: "src/feedback.tsx",
    button: "screenshot",
    start: vitePreview,
  },
  // The tag in a page a server renders, which is the whole install on Rails,
  // Laravel, Django, WordPress, a Shopify theme and plain HTML. One page
  // stands for all six: what differs between them is the template the tag is
  // pasted into, not anything the browser is sent. (The Shopify app's embed
  // block is checked against the widget in widget/src/shopify-embed.test.ts.)
  {
    name: "script-tag",
    title: "Script tag",
    guides: ["html", "rails", "laravel", "django", "wordpress", "shopify"],
    config: "index.html",
    button: "chooser",
    files: ".",
  },
  // The tag Google Tag Manager adds: by script, its settings in the URL, as
  // the template's injectScript and the guide's Custom HTML tag both do.
  {
    name: "tag-manager",
    title: "Tag manager",
    guides: ["google-tag-manager"],
    config: "index.html",
    button: "chooser",
    files: ".",
  },
  // The Segment guide's snippet: the widget's tag added by a script after
  // the page has loaded, as Segment's own loader will add it, and the user
  // taken from analytics.js (a stand-in here, in the page).
  {
    name: "segment",
    title: "Segment",
    guides: ["segment"],
    config: "index.html",
    button: "chooser",
    identified: "html[data-analytics=ready]",
    files: ".",
  },
];
