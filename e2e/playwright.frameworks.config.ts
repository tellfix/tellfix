import { defineConfig, devices } from "@playwright/test";

import { DASHBOARD_URL } from "./env.ts";
import { backendServer, dashboardServer } from "./servers.ts";

// The install guides end to end (frameworks/frameworks.spec.ts): an app per
// framework, built with `@tellfix/web` from its packed tarball, sending a
// report to the real backend. Apart from playwright.config.ts because every
// test here installs a framework from npm, which the other tests have no
// reason to wait for.

export default defineConfig({
  testDir: "./frameworks",
  // not whatever an app under frameworks/apps brings
  testMatch: "frameworks.spec.ts",
  // builds and packs @tellfix/web once, before any app installs it
  globalSetup: "./frameworks/pack.ts",
  // Each test has its own app, port and project, so they run side by side;
  // what they share (npm's cache, the backend) is safe to share.
  fullyParallel: true,
  workers: process.env.CI ? 2 : 3,
  forbidOnly: Boolean(process.env.CI),
  // An npm install and a production build, per test. The steps in the
  // browser have their own, shorter limits.
  timeout: 600_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: DASHBOARD_URL,
    viewport: { width: 1280, height: 800 },
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: "retain-on-failure",
    video: "retain-on-failure",
  },
  webServer: [backendServer, dashboardServer],
});
