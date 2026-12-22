import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { join } from "node:path";

import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";

import { API_URL, DASHBOARD_URL, EXTENSION_SITE_PORT } from "../env.ts";
import { signIn, type Person } from "./people.ts";

// The browser extension (extension/) end to end: built for this backend and
// loaded unpacked into Chromium, it signs in through the real dashboard and
// sends a report from a page whose Content Security Policy lets the page
// reach nothing but itself.
//
// Playwright can't click a toolbar button, which is what grants activeTab.
// So this build adds <all_urls> to its host permissions (the build's
// TELLFIX_EXTENSION_EXTRA_HOSTS, never set for the stores), and the popup is
// opened as a tab of its own, told which tab to report on with ?tab=.

const SITE = `http://localhost:${EXTENSION_SITE_PORT}`;

/** A checkout page that allows its own scripts and requests and nothing more:
 *  no inline script, and no request to Tellfix. */
const CSP =
  "default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'";

const PAGES: Record<string, { type: string; body: string }> = {
  "/": {
    type: "text/html",
    body: `<!doctype html><html><head><title>Checkout (staging)</title><script src="/app.js"></script></head>
<body style="font-family:sans-serif"><h1>Checkout</h1><p>Total: <b id="total">$42.00</b></p><button id="pay">Pay now</button></body></html>`,
  },
  "/app.js": {
    type: "text/javascript",
    body: `document.addEventListener("click", (e) => {
  if (e.target.id !== "pay") return;
  fetch("/api/pay", { method: "POST" });
  console.error("Payment failed: card declined");
});`,
  },
};

let site: Server;

test.beforeAll(async () => {
  site = createServer((req, res) => {
    const page = PAGES[req.url ?? ""];
    res.writeHead(page ? 200 : 404, { "content-type": page?.type ?? "text/plain", "content-security-policy": CSP });
    res.end(page?.body ?? "not found");
  });
  await new Promise<void>((resolve) => site.listen(EXTENSION_SITE_PORT, resolve));
});

test.afterAll(async () => {
  await new Promise((resolve) => site.close(resolve));
});

/** The extension, built for this backend into the test's own folder. */
function buildExtension(out: string): void {
  execFileSync(process.execPath, [join(import.meta.dirname, "../../extension/scripts/build.ts")], {
    env: {
      ...process.env,
      TELLFIX_API_URL: API_URL,
      TELLFIX_EXTENSION_OUT: out,
      TELLFIX_EXTENSION_EXTRA_HOSTS: "<all_urls>",
    },
    stdio: "inherit",
  });
}

async function launch(
  extension: string,
  profile: string,
  hasTouch: boolean,
): Promise<{ context: BrowserContext; id: string }> {
  const context = await chromium.launchPersistentContext(profile, {
    // Chromium's own headless mode; the headless shell can't load extensions.
    channel: "chromium",
    hasTouch,
    viewport: { width: 1280, height: 800 },
    baseURL: DASHBOARD_URL,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  return { context, id: new URL(worker.url()).host };
}

/** The tab showing `url`, by the id the extension knows it by. */
async function tabId(popup: Page, url: string): Promise<number> {
  return popup.evaluate(async (wanted) => {
    const tabs = await (
      globalThis as unknown as { chrome: { tabs: { query(q: object): Promise<{ id: number; url: string }[]> } } }
    ).chrome.tabs.query({});
    const tab = tabs.find((t) => t.url === wanted);
    if (!tab) throw new Error(`no tab at ${wanted}`);
    return tab.id;
  }, url);
}

// Both builds use an MV3 worker. Chromium exercises the Safari bundle and
// its DOM fallback here. WebKit and real permissions need the device pass.
test("the Chrome build signs in and reports from a page with a strict CSP", () => reportBug("Chrome"));
test("the Safari build reports with DOM capture and touch markup under a strict CSP", () => reportBug("Safari"));

async function reportBug(browser: "Chrome" | "Safari") {
  const testInfo = test.info();
  const out = testInfo.outputPath("extension");
  buildExtension(out);
  const extension = join(out, browser.toLowerCase());
  const { context, id } = await launch(extension, testInfo.outputPath("profile"), browser === "Safari");
  const page = context.pages()[0] ?? (await context.newPage());
  const lee: Person = {
    name: "Lee",
    email: `lee.${browser.toLowerCase()}@acme.test`,
    context,
    page,
    say: async () => {},
  };

  await test.step("Lee has a Tellfix account and a project", async () => {
    await page.goto("/login");
    await signIn(lee);
    await page.getByPlaceholder("Project name - e.g. Acme Store").fill("Acme staging");
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page).toHaveURL(/\/projects\/[0-9a-f-]+$/);
  });
  const projectId = page.url().split("/").at(-1)!;

  const shop = await context.newPage();
  if (browser === "Safari") await shop.setViewportSize({ width: 390, height: 844 });
  await test.step("the checkout page allows nothing but itself", async () => {
    await shop.goto(`${SITE}/`);
    await expect(shop.getByRole("heading", { name: "Checkout" })).toBeVisible();
    // the page itself can't reach Tellfix: a widget sending from here would fail
    const reached = await shop.evaluate(
      (api) =>
        fetch(`${api}/health`).then(
          () => "reached",
          () => "blocked",
        ),
      API_URL,
    );
    expect(reached).toBe("blocked");
    await shop.getByRole("button", { name: "Pay now" }).click();
  });

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${id}/popup.html`);
  const target = await tabId(popup, `${SITE}/`);
  await popup.goto(`chrome-extension://${id}/popup.html?tab=${target}`);

  await test.step("signs in from the popup, approving in the dashboard", async () => {
    await popup.getByRole("button", { name: "Sign in to Tellfix" }).click();
    // A tab the extension opens is not always announced as a new page, so look for it.
    const approvalTab = () => context.pages().find((p) => p.url().startsWith(`${DASHBOARD_URL}/cli?code=`));
    await expect.poll(approvalTab).toBeTruthy();
    const tab = approvalTab()!;
    await expect(tab.getByRole("heading", { name: "Sign in to the Tellfix browser extension?" })).toBeVisible();
    await expect(tab.getByText(`Tellfix for ${browser}`)).toBeVisible();
    // the code the popup shows is the one the dashboard asks about
    const code = (await popup.locator(".code").textContent())?.trim();
    await expect(tab.getByLabel("Code")).toHaveText(code ?? "");
    await tab.getByRole("button", { name: "Approve" }).click();
    await expect(tab.getByRole("heading", { name: "You're signed in" })).toBeVisible();
    await tab.close();
  });

  await test.step("the only project is picked, and the widget opens on the page", async () => {
    // the background polls every 5 seconds
    await expect(popup.getByText(lee.email)).toBeVisible({ timeout: 30_000 });
    await expect(popup.getByLabel("Reports go to")).toHaveValue(projectId);
    await popup.getByRole("button", { name: "Report a bug on this page" }).click();
    // and the popup closes itself
    await expect.poll(() => popup.isClosed()).toBe(true);
    await expect(shop.getByText("Reporting to Acme staging")).toBeVisible();
  });

  await test.step("reports a bug with a screenshot of the tab", async () => {
    // the tab has to be the one on screen to be photographed
    await shop.bringToFront();
    if (browser === "Safari") {
      // Simulate Safari refusing captureVisibleTab. The injected widget must
      // still produce a PNG using its bundled DOM renderer.
      await context.serviceWorkers()[0]!.evaluate(() => {
        const scope = globalThis as unknown as { chrome: { tabs: object }; browser?: { tabs: object } };
        const { tabs } = scope.browser ?? scope.chrome;
        const refused = Object.assign(globalThis, { refusedCaptures: 0 });
        Object.defineProperty(tabs, "captureVisibleTab", {
          value: async () => {
            refused.refusedCaptures += 1;
            throw new Error("No permission");
          },
        });
      });
    }
    await shop.getByRole("button", { name: /^Screenshot/ }).click();
    if (browser === "Safari") {
      const canvas = shop.getByRole("application", { name: /^Markup canvas/ });
      await canvas.tap({ position: { x: 10, y: 50 } });
      await canvas.tap({ position: { x: 210, y: 145 } });
      await expect(shop.getByRole("button", { name: "Box 1" })).toBeVisible();
      // The picture above is the DOM renderer's only if the tab capture was tried and refused.
      const refusals = () => (globalThis as unknown as { refusedCaptures: number }).refusedCaptures;
      expect(await context.serviceWorkers()[0]!.evaluate(refusals)).toBeGreaterThan(0);
    }
    await shop.getByRole("button", { name: "Next" }).click();
    await shop.getByRole("button", { name: "Prefer to type?" }).click();
    await shop.getByPlaceholder("Describe what went wrong").fill("Pay now does nothing");
    await shop.getByRole("button", { name: "Send", exact: true }).click();
    await expect(shop.getByText("Thanks! Feedback sent.")).toBeVisible();
  });

  await test.step("the report is in the project, from the extension, signed by Lee", async () => {
    const res = await context.request.get(`${API_URL}/api/projects/${projectId}/issues`);
    expect(res.status()).toBe(200);
    const [issue] = (await res.json()) as {
      text: string;
      screenshot?: { url: string };
      metadata: { url: string; source?: string; identity?: { email?: string }; console?: { text: string }[] };
    }[];
    expect(issue).toMatchObject({
      text: "Pay now does nothing",
      metadata: { url: `${SITE}/`, source: "extension", identity: { email: lee.email } },
    });
    // a PNG of the tab as it was on screen, the size of the window
    const shot = await context.request.get(issue?.screenshot?.url ?? "");
    expect(shot.status()).toBe(200);
    const png = await shot.body();
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(png.readUInt32BE(16)).toBe(shop.viewportSize()?.width);
  });

  await context.close();
}
