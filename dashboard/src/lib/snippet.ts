import { EARLY_SNIPPET, EARLY_SNIPPET_HASH } from "@tellfix/core";

export const WIDGET_SRC = "https://app.tellfix.app/widget.js";

/** A button the customer puts anywhere in their app; a click opens the
 *  widget's feature-request form. Needs the install tag on the page. */
export const FEATURE_BUTTON_SNIPPET = `<button data-tellfix="feature">Request a feature</button>`;

const OPEN_BUTTON = '<button type="button" data-tellfix="open">Send feedback</button>';

export type WidgetPosition = "bottom-right" | "bottom-left" | "top-right" | "top-left";
export type WidgetThemeOption = "dark" | "light" | "system";
export type WidgetTriggerMode = "floating" | "manual";
export type WidgetConsoleCapture = "warn" | "all";

/** Interactive widget configuration options surfaced in the install hub,
 *  matching `widget/src/lib/config.ts` and `@tellfix/web` SDK props. */
export interface WidgetSnippetOptions {
  position: WidgetPosition;
  theme: WidgetThemeOption;
  trigger: WidgetTriggerMode;
  featureRequests: boolean;
  network: boolean;
  console: WidgetConsoleCapture;
}

export const DEFAULT_WIDGET_OPTIONS: Readonly<WidgetSnippetOptions> = {
  position: "bottom-right",
  theme: "dark",
  trigger: "floating",
  featureRequests: true,
  network: true,
  console: "warn",
};

function resolveOptions(options?: Partial<WidgetSnippetOptions>): WidgetSnippetOptions {
  return { ...DEFAULT_WIDGET_OPTIONS, ...options };
}

function htmlOptionAttributes(options: WidgetSnippetOptions): string[] {
  const attrs: string[] = [];
  if (options.position !== DEFAULT_WIDGET_OPTIONS.position) attrs.push(`data-position="${options.position}"`);
  if (options.theme !== DEFAULT_WIDGET_OPTIONS.theme) attrs.push(`data-theme="${options.theme}"`);
  if (options.trigger === "manual") attrs.push('data-mode="mount"');
  if (!options.featureRequests) attrs.push('data-feature-requests="off"');
  if (!options.network) attrs.push('data-network="off"');
  if (options.console === "all") attrs.push('data-console="all"');
  return attrs;
}

function trailOptionEntries(options: WidgetSnippetOptions, quote: '"' | "'" = '"'): string[] {
  const entries: string[] = [];
  if (!options.network) entries.push("network: false");
  if (options.console === "all") entries.push(`console: ${quote}all${quote}`);
  return entries;
}

function sdkOptionEntries(projectKey: string, endpoint: string, resolved: WidgetSnippetOptions): string[] {
  const entries: string[] = [`projectKey: "${projectKey}"`];
  if (endpoint !== CLOUD_ENDPOINT) entries.push(`endpoint: "${endpoint}"`);
  if (resolved.position !== DEFAULT_WIDGET_OPTIONS.position) entries.push(`position: "${resolved.position}"`);
  if (resolved.theme !== DEFAULT_WIDGET_OPTIONS.theme) entries.push(`theme: "${resolved.theme}"`);
  if (resolved.trigger === "manual") entries.push('trigger: "manual"');
  if (!resolved.featureRequests) entries.push("featureRequests: false");
  const trail = trailOptionEntries(resolved);
  if (trail.length > 0) entries.push(`trail: { ${trail.join(", ")} }`);
  return entries;
}

/** The install script tag a customer pastes before `</body>`, with any
 *  non-default `data-*` attributes matching `widget/src/lib/config.ts`. */
export function snippetFor(projectKey: string, endpoint: string, options?: Partial<WidgetSnippetOptions>): string {
  const resolved = resolveOptions(options);
  const extra = htmlOptionAttributes(resolved);
  const attrs = [`src="${WIDGET_SRC}"`, `data-project="${projectKey}"`, `data-endpoint="${endpoint}"`, ...extra];
  const script = `<script ${attrs.join(" ")}></script>`;
  return resolved.trigger === "manual" ? `${OPEN_BUTTON}\n${script}` : script;
}

/** React & Next.js snippet using `@tellfix/web/react`'s `<Tellfix />` component. */
export function reactSnippetFor(projectKey: string, endpoint: string, options?: Partial<WidgetSnippetOptions>): string {
  const resolved = resolveOptions(options);
  const props: string[] = [`projectKey="${projectKey}"`];
  if (endpoint !== CLOUD_ENDPOINT) props.push(`endpoint="${endpoint}"`);
  if (resolved.position !== DEFAULT_WIDGET_OPTIONS.position) props.push(`position="${resolved.position}"`);
  if (resolved.theme !== DEFAULT_WIDGET_OPTIONS.theme) props.push(`theme="${resolved.theme}"`);
  if (resolved.trigger === "manual") props.push('trigger="manual"');
  if (!resolved.featureRequests) props.push("featureRequests={false}");
  const trail = trailOptionEntries(resolved);
  if (trail.length > 0) props.push(`trail={{ ${trail.join(", ")} }}`);

  const tag =
    props.length <= 2
      ? `<Tellfix ${props.join(" ")} />`
      : ["<Tellfix", ...props.map((prop) => `  ${prop}`), "/>"].join("\n");

  if (resolved.trigger === "manual") {
    return [
      "// npm install @tellfix/web",
      "// Save as Feedback.tsx and render <Feedback /> in your app.",
      '"use client";',
      'import { Tellfix, useTellfix } from "@tellfix/web/react";',
      "",
      "export function Feedback() {",
      "  const { open } = useTellfix();",
      "  return (",
      "    <>",
      ...tag.split("\n").map((line) => `      ${line}`),
      '      <button type="button" onClick={open}>Send feedback</button>',
      "    </>",
      "  );",
      "}",
    ].join("\n");
  }

  return ["// npm install @tellfix/web", 'import { Tellfix } from "@tellfix/web/react";', "", tag].join("\n");
}

/** Vue & Nuxt snippet using `@tellfix/web/vue`'s `<Tellfix>` component. */
export function vueSnippetFor(projectKey: string, endpoint: string, options?: Partial<WidgetSnippetOptions>): string {
  const resolved = resolveOptions(options);
  const props: string[] = [`project-key="${projectKey}"`];
  if (endpoint !== CLOUD_ENDPOINT) props.push(`endpoint="${endpoint}"`);
  if (resolved.position !== DEFAULT_WIDGET_OPTIONS.position) props.push(`position="${resolved.position}"`);
  if (resolved.theme !== DEFAULT_WIDGET_OPTIONS.theme) props.push(`theme="${resolved.theme}"`);
  if (resolved.trigger === "manual") props.push('trigger="manual"');
  if (!resolved.featureRequests) props.push(':feature-requests="false"');
  const trail = trailOptionEntries(resolved, "'");
  if (trail.length > 0) props.push(`:trail="{ ${trail.join(", ")} }"`);

  const tag =
    props.length <= 2
      ? [`  <Tellfix ${props.join(" ")} />`]
      : ["  <Tellfix", ...props.map((prop) => `    ${prop}`), "  />"];

  if (resolved.trigger === "manual") {
    return [
      "<!-- npm install @tellfix/web -->",
      "<!-- Add to your root component and keep what it renders, such as <NuxtPage /> in Nuxt. -->",
      '<script setup lang="ts">',
      'import { Tellfix, useTellfix } from "@tellfix/web/vue";',
      "",
      "const tellfix = useTellfix();",
      "</script>",
      "",
      "<template>",
      ...tag,
      '  <button type="button" @click="tellfix.open()">Send feedback</button>',
      "</template>",
    ].join("\n");
  }

  return [
    "<!-- npm install @tellfix/web -->",
    "<!-- Add to your root component and keep what it renders, such as <NuxtPage /> in Nuxt. -->",
    '<script setup lang="ts">',
    'import { Tellfix } from "@tellfix/web/vue";',
    "</script>",
    "",
    "<template>",
    ...tag,
    "</template>",
  ].join("\n");
}

/** Svelte & SvelteKit snippet using `@tellfix/web/svelte`'s `initTellfix()`. */
export function svelteSnippetFor(
  projectKey: string,
  endpoint: string,
  options?: Partial<WidgetSnippetOptions>,
): string {
  const resolved = resolveOptions(options);
  const entries = sdkOptionEntries(projectKey, endpoint, resolved);
  const call =
    entries.length === 1
      ? [`  initTellfix({ ${entries[0]} });`]
      : ["  initTellfix({", ...entries.map((entry) => `    ${entry},`), "  });"];

  if (resolved.trigger === "manual") {
    return [
      "<!-- npm install @tellfix/web -->",
      "<!-- Add to your root component and keep what it renders: {@render children()} in SvelteKit. -->",
      '<script lang="ts">',
      '  import { initTellfix, useTellfix } from "@tellfix/web/svelte";',
      "",
      ...call,
      "  const tellfix = useTellfix();",
      "</script>",
      "",
      '<button type="button" onclick={() => tellfix.open()}>Send feedback</button>',
    ].join("\n");
  }

  return [
    "<!-- npm install @tellfix/web -->",
    "<!-- Add to your root component and keep what it renders: {@render children()} in SvelteKit. -->",
    '<script lang="ts">',
    '  import { initTellfix } from "@tellfix/web/svelte";',
    "",
    ...call,
    "</script>",
  ].join("\n");
}

/** Angular snippet using `@tellfix/web/angular`'s `provideTellfix()`. */
export function angularSnippetFor(
  projectKey: string,
  endpoint: string,
  options?: Partial<WidgetSnippetOptions>,
): string {
  const resolved = resolveOptions(options);
  const entries = sdkOptionEntries(projectKey, endpoint, resolved);
  const providers =
    entries.length === 1
      ? [`  providers: [provideTellfix({ ${entries[0]} })],`]
      : ["  providers: [", "    provideTellfix({", ...entries.map((entry) => `      ${entry},`), "    }),", "  ],"];

  const config = [
    "// npm install @tellfix/web",
    "// Add provideTellfix() to your app config, next to the providers it has.",
    'import type { ApplicationConfig } from "@angular/core";',
    'import { provideTellfix } from "@tellfix/web/angular";',
    "",
    "export const appConfig: ApplicationConfig = {",
    ...providers,
    "};",
  ];

  if (resolved.trigger === "manual") {
    return [
      ...config,
      "",
      "// In any component:",
      'import { Component } from "@angular/core";',
      'import { injectTellfix } from "@tellfix/web/angular";',
      "",
      "@Component({",
      '  selector: "app-feedback-button",',
      '  template: `<button type="button" (click)="tellfix.open()">Send feedback</button>`,',
      "})",
      "export class FeedbackButton {",
      "  protected readonly tellfix = injectTellfix();",
      "}",
    ].join("\n");
  }

  return config.join("\n");
}

/** Where a customer can add Tellfix. Web channels ship first; native mobile
 *  SDKs add their own entries when they ship. */
export type InstallPlatform =
  | "web"
  | "react"
  | "vue"
  | "svelte"
  | "angular"
  | "cli"
  | "cms"
  | "extension"
  | "ios"
  | "android"
  | "react-native"
  | "flutter";

export const NATIVE_PLATFORMS: ReadonlySet<InstallPlatform> = new Set(["ios", "android", "react-native", "flutter"]);

/** The hosted service's ingest endpoint. Channels that only know this one
 *  (the WordPress plugin hard-codes it) are offered only when the dashboard
 *  talks to it. */
export const CLOUD_ENDPOINT = "https://app.tellfix.app/ingest";

export type CmsProvider = "gtm" | "shopify" | "wordpress" | "segment";

export interface CmsProviderTab {
  id: CmsProvider;
  label: string;
  file: string;
  cloudOnly?: boolean;
  copyLabel?: string;
  supportsOptions?: boolean;
  code(projectKey: string, endpoint: string, options?: Partial<WidgetSnippetOptions>): string;
}

export interface InstallTab {
  platform: InstallPlatform;
  label: string;
  /** What the code goes in, shown above it: `index.html`, `Terminal`. */
  file: string;
  /** False keeps the tab hidden. */
  shipped: boolean;
  /** True when the channel can only send to the hosted service, so a
   *  self-hosted dashboard leaves it out. */
  cloudOnly?: boolean;
  /** Copy button label override; defaults to "Copy snippet". */
  copyLabel?: string;
  /** True when widget configuration controls apply to this channel. */
  supportsOptions?: boolean;
  /** The code or steps to paste, with the project's key and endpoint filled
   *  in (and its id, for the CLI), and any widget configuration options. */
  code(projectKey: string, endpoint: string, projectId?: string, options?: Partial<WidgetSnippetOptions>): string;
}

/** The CLI's login and `init`, by project id (ids never need shell quoting,
 *  and unlike names they are unique), with `--url` for a self-hosted server. */
function cliCommand(_projectKey: string, endpoint: string, projectId?: string): string {
  const url = endpoint === CLOUD_ENDPOINT ? "" : ` --url ${endpoint.replace(/\/ingest$/, "")}`;
  const project = projectId ? ` --project ${projectId}` : "";
  return [`npx -y @tellfix/cli login${url}`, `npx -y @tellfix/cli init${project}${url}`].join("\n");
}

function wordpressSteps(projectKey: string): string {
  return [
    "1. Download https://tellfix.app/downloads/tellfix-wordpress.zip",
    "2. In WordPress, go to Plugins > Add New Plugin > Upload Plugin, choose the zip, then Install Now and Activate.",
    `3. Go to Settings > Tellfix, paste the project key ${projectKey} and save.`,
  ].join("\n");
}

/** A Custom HTML tag for Google Tag Manager: the template isn't in the
 *  Community Template Gallery yet. widget.js reads its settings from its own
 *  query string when a loader can't set data-* attributes. */
export function gtmSnippetFor(projectKey: string, endpoint: string, options?: Partial<WidgetSnippetOptions>): string {
  const resolved = resolveOptions(options);
  const queryParts: string[] = [`project=${encodeURIComponent(projectKey)}`];
  if (resolved.position !== DEFAULT_WIDGET_OPTIONS.position) {
    queryParts.push(`position=${encodeURIComponent(resolved.position)}`);
  }
  if (resolved.theme !== DEFAULT_WIDGET_OPTIONS.theme) {
    queryParts.push(`theme=${encodeURIComponent(resolved.theme)}`);
  }
  if (resolved.trigger === "manual") {
    queryParts.push("mode=mount");
  }
  if (!resolved.featureRequests) {
    queryParts.push("feature-requests=off");
  }
  if (!resolved.network) {
    queryParts.push("network=off");
  }
  if (resolved.console === "all") {
    queryParts.push("console=all");
  }
  return [
    ...(resolved.trigger === "manual" ? [OPEN_BUTTON] : []),
    "<script>",
    "  (function () {",
    '    var tag = document.createElement("script");',
    `    tag.src = "${WIDGET_SRC}?${queryParts.join("&")}&endpoint=" + encodeURIComponent("${endpoint}");`,
    "    document.head.appendChild(tag);",
    "  })();",
    "</script>",
  ].join("\n");
}

function segmentSteps(projectKey: string, endpoint: string, options?: Partial<WidgetSnippetOptions>): string {
  return [
    "On pages using Segment Analytics.js, paste this alongside it before </body>.",
    "",
    snippetFor(projectKey, endpoint, options),
  ].join("\n");
}

function extensionSteps(_projectKey: string, endpoint: string): string {
  const build = `TELLFIX_API_URL="${endpoint.replace(/\/ingest$/, "")}" pnpm -F @tellfix/extension build`;
  const install =
    endpoint === CLOUD_ENDPOINT
      ? [
          "Install the Tellfix browser extension for Chrome or Firefox.",
          "Safari is in testing. If you have a test build, open the Tellfix app for setup instructions.",
        ]
      : [
          "Build the browser extension for your server from the Tellfix repository root.",
          "pnpm install --frozen-lockfile",
          build,
          "In Chrome, enable Developer mode at chrome://extensions and load extension/dist/chrome unpacked.",
          "In Firefox, open about:debugging > This Firefox > Load Temporary Add-on and select extension/dist/firefox/manifest.json.",
          "For Safari on Mac, iPhone or iPad, build the test apps on a Mac with Xcode.",
          `${build}:safari`,
          "See extension/safari/README.md for signing and setup.",
        ];
  return [
    ...install,
    "Open Tellfix from the browser toolbar or Safari page menu and sign in.",
    "Select your project by name and report a bug on the current page.",
  ].join("\n");
}

const CMS_PROVIDERS: readonly CmsProviderTab[] = [
  {
    id: "gtm",
    label: "Google Tag Manager",
    file: "Google Tag Manager: Custom HTML tag",
    supportsOptions: true,
    code: gtmSnippetFor,
  },
  {
    id: "shopify",
    label: "Shopify",
    file: "layout/theme.liquid, before </body>",
    supportsOptions: true,
    code: snippetFor,
  },
  {
    id: "wordpress",
    label: "WordPress",
    file: "WordPress admin",
    cloudOnly: true,
    copyLabel: "Copy steps",
    supportsOptions: false,
    code: (projectKey) => wordpressSteps(projectKey),
  },
  {
    id: "segment",
    label: "Segment",
    file: "Segment Analytics.js",
    copyLabel: "Copy instructions",
    supportsOptions: true,
    code: segmentSteps,
  },
];

/** CMS and tag-manager adapters offered inside the CMS & Tag Managers tab. */
export function cmsProviders(endpoint = CLOUD_ENDPOINT): CmsProviderTab[] {
  return CMS_PROVIDERS.filter((provider) => !provider.cloudOnly || endpoint === CLOUD_ENDPOINT);
}

const INSTALL_TABS: readonly InstallTab[] = [
  {
    platform: "web",
    label: "HTML Script",
    file: "index.html",
    shipped: true,
    supportsOptions: true,
    code: (projectKey, endpoint, _projectId, options) => snippetFor(projectKey, endpoint, options),
  },
  {
    platform: "react",
    label: "React & Next.js",
    file: "app/layout.tsx or App.tsx",
    shipped: true,
    supportsOptions: true,
    code: (projectKey, endpoint, _projectId, options) => reactSnippetFor(projectKey, endpoint, options),
  },
  {
    platform: "vue",
    label: "Vue & Nuxt",
    file: "src/App.vue or app/app.vue",
    shipped: true,
    supportsOptions: true,
    code: (projectKey, endpoint, _projectId, options) => vueSnippetFor(projectKey, endpoint, options),
  },
  {
    platform: "svelte",
    label: "Svelte & SvelteKit",
    file: "src/routes/+layout.svelte or src/App.svelte",
    shipped: true,
    supportsOptions: true,
    code: (projectKey, endpoint, _projectId, options) => svelteSnippetFor(projectKey, endpoint, options),
  },
  {
    platform: "angular",
    label: "Angular",
    file: "src/app/app.config.ts",
    shipped: true,
    supportsOptions: true,
    code: (projectKey, endpoint, _projectId, options) => angularSnippetFor(projectKey, endpoint, options),
  },
  {
    platform: "cli",
    label: "CLI",
    file: "Terminal, in your app's folder",
    shipped: true,
    copyLabel: "Copy commands",
    code: cliCommand,
  },
  {
    platform: "cms",
    label: "CMS & Tag Managers",
    file: "Google Tag Manager: Custom HTML tag",
    shipped: true,
    supportsOptions: true,
    code: (projectKey, endpoint, _projectId, options) => gtmSnippetFor(projectKey, endpoint, options),
  },
  {
    platform: "extension",
    label: "Browser Extension",
    file: "Chrome, Firefox & Safari (testing)",
    shipped: true,
    copyLabel: "Copy steps",
    code: extensionSteps,
  },
  {
    platform: "ios",
    label: "iOS",
    file: "App.swift or AppDelegate.swift",
    shipped: true,
    code: (projectKey, endpoint) =>
      [
        "// In Xcode, add mobile/ios from the Tellfix source as a local package.",
        "import Foundation",
        "import Tellfix",
        "",
        "// Inside App.init() or application(_:didFinishLaunchingWithOptions:)",
        `Tellfix.start(projectKey: "${projectKey}", options: .init(`,
        "    trigger: .shake,",
        `    endpoint: URL(string: "${endpoint}")!`,
        "))",
        "",
        "// In a button action, call Tellfix.open()",
      ].join("\n"),
  },
  {
    platform: "android",
    label: "Android",
    file: "Application.kt",
    shipped: true,
    code: (projectKey, endpoint) =>
      [
        "// Add the Tellfix Android source build first. See /install/android.",
        "import app.tellfix.*",
        "",
        "// In Application.onCreate(), after super.onCreate()",
        `Tellfix.start(this, projectKey = "${projectKey}", options = TellfixOptions(`,
        "    trigger = Trigger.SHAKE,",
        `    endpoint = "${endpoint}"`,
        "))",
        "",
        "// In a button action, call Tellfix.open()",
      ].join("\n"),
  },
  {
    platform: "react-native",
    label: "React Native & Expo",
    file: "App.tsx",
    shipped: true,
    code: (projectKey, endpoint) =>
      [
        'import { Tellfix } from "@tellfix/react-native";',
        "",
        "Tellfix.start({",
        `  projectKey: ${JSON.stringify(projectKey)},`,
        `  endpoint: ${JSON.stringify(endpoint)},`,
        '  trigger: "shake",',
        "});",
        "",
        "// In a button handler, call Tellfix.open()",
      ].join("\n"),
  },
  {
    platform: "flutter",
    label: "Flutter",
    file: "lib/main.dart",
    shipped: true,
    code: (projectKey, endpoint) =>
      [
        "import 'package:flutter/widgets.dart';",
        "import 'package:tellfix/tellfix.dart';",
        "",
        "Future<void> main() async {",
        "  WidgetsFlutterBinding.ensureInitialized();",
        "  await Tellfix.start(",
        `    projectKey: ${JSON.stringify(projectKey).replaceAll("$", "\\$")},`,
        `    endpoint: ${JSON.stringify(endpoint).replaceAll("$", "\\$")},`,
        "    trigger: TellfixTrigger.shake,",
        "  );",
        "  runApp(TellfixScope(child: MyApp()));",
        "}",
        "",
        "// In a button handler, call Tellfix.open()",
      ].join("\n"),
  },
];

/** The tabs to offer: those whose channel or SDK has shipped, HTML first,
 *  without the hosted-only ones when `endpoint` is a self-hosted server. */
export function installTabs(tabs: readonly InstallTab[] = INSTALL_TABS, endpoint = CLOUD_ENDPOINT): InstallTab[] {
  return tabs.filter((tab) => tab.shipped && (!tab.cloudOnly || endpoint === CLOUD_ENDPOINT));
}

/** Whether a native SDK (iOS, Android, React Native, Flutter) has shipped.
 *  Until one has, nothing the app-only settings describe can happen, so they
 *  stay hidden the same way the install tabs do. */
export function nativeSdkShipped(tabs: readonly InstallTab[] = INSTALL_TABS): boolean {
  return installTabs(tabs).some((tab) => NATIVE_PLATFORMS.has(tab.platform));
}

/** The optional first line of `<head>` that keeps console errors from before
 *  the widget loads (packages/core/src/early.ts). The same for every project. */
export const EARLY_TAG = `<script>${EARLY_SNIPPET}</script>`;

/** What a strict Content Security Policy adds to `script-src` to allow it. */
export { EARLY_SNIPPET_HASH };
