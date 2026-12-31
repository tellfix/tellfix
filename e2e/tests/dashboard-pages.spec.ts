import { expect, test, type Locator, type Page } from "@playwright/test";

import { API_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { sendReport } from "./report.ts";
import { seed } from "./seed.ts";

// What only a browser can tell about the dashboard's pages on a desktop: that
// each scrolls its own column and never the document, which would carry the
// sidebar away and leave an empty screen, and that the filters stay readable
// in every state, in both themes.

test("a desktop page never outgrows the window, and its filters stay readable", async ({
  browser,
  request,
}, testInfo) => {
  // twelve page loads, each waited out until its requests stop: over four
  // minutes on a small machine
  test.setTimeout(480_000);
  const { projectId, projectKey, email } = seed("seed-e2e-dashboard-pages.ts");
  const ada = await person(browser, testInfo, "Ada", email);
  const { page } = ada;
  const base = `/projects/${projectId}`;
  let reportId = "";
  let featureId = "";
  let teamId = "";

  await test.step("sign in, with reports and a feature waiting", async () => {
    for (let i = 1; i <= 8; i++) {
      reportId = await sendReport(request, page, { projectKey, text: `Coupon box rejects code ${i}`, site: "pages" });
    }
    await signIn(ada);
    const made = await page.request.post(`${API_URL}/api/projects/${projectId}/features`, {
      data: { title: "Dark mode", description: "For late nights. ".repeat(200) },
    });
    expect(made.status()).toBe(201);
    featureId = ((await made.json()) as { id: string }).id;
    const project = await page.request.get(`${API_URL}/api/projects/${projectId}`);
    teamId = ((await project.json()) as { team: { id: string } }).team.id;
  });

  const pages: Array<[name: string, path: string, ready: Locator]> = [
    ["Settings", `${base}/settings`, page.getByRole("heading", { name: "Domains" })],
    ["Reports", base, page.getByText("Coupon box rejects code 8").first()],
    ["a report", `${base}/issues/${reportId}`, page.getByText("Coupon box rejects code 8").first()],
    ["Analytics", `${base}/analytics`, page.getByRole("group", { name: "Feedback kind filter" })],
    ["Features", `${base}/features`, page.getByRole("link", { name: /Dark mode/ })],
    ["a feature", `${base}/features/${featureId}`, page.getByText("For late nights.").first()],
    ["the project's team", `${base}/team`, page.getByRole("heading", { level: 1 })],
    ["a team", `/teams/${teamId}`, page.getByRole("heading", { level: 1 })],
    ["API tokens", "/account/tokens", page.getByRole("heading", { level: 1 })],
  ];
  // Short enough that every page has more than fits.
  await page.setViewportSize({ width: 1280, height: 500 });
  for (const [name, path, ready] of pages) {
    await test.step(`${name} scrolls inside the window`, async () => {
      await page.goto(path);
      await expect(ready).toBeVisible();
      await page.waitForLoadState("networkidle");
      expect.soft(await documentOverflow(page), `${name}: how far the document reaches below the window`).toBe(0);
    });
  }

  await page.setViewportSize({ width: 1280, height: 800 });
  for (const [name, path] of [
    ["Reports", base],
    ["Analytics", `${base}/analytics`],
    ["Features", `${base}/features`],
  ] as const) {
    await test.step(`${name}'s filters are readable in every state`, async () => {
      await page.goto(path);
      const items = page.locator('[data-slot="filter-toggle-item"]');
      for (const theme of ["dark", "light"]) {
        await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
        for (const state of ["on", "off"]) {
          const item = items.and(page.locator(`[data-state="${state}"]`)).first();
          await expect(item).toBeVisible();
          const label = `${name}, ${theme}, ${state === "on" ? "selected" : "not selected"}`;
          await page.mouse.move(0, 0);
          expect.soft(await contrast(item), label).toBeGreaterThanOrEqual(4.5);
          await item.hover();
          expect.soft(await contrast(item), `${label}, hovered`).toBeGreaterThanOrEqual(4.5);
          await page.mouse.down();
          expect.soft(await contrast(item), `${label}, pressed`).toBeGreaterThanOrEqual(4.5);
          // let go elsewhere, so the press picks nothing
          await page.mouse.move(0, 0);
          await page.mouse.up();
        }
      }
    });
  }
});

/** How many px of the document lie below the window. */
const documentOverflow = (page: Page) =>
  page.evaluate(() => (document.scrollingElement?.scrollHeight ?? Number.NaN) - innerHeight);

/** The contrast of an element's text with what is painted behind it, both read
 *  back from a canvas, so any color format and see-through layers count as drawn. */
const contrast = (item: Locator) =>
  item.evaluate((el) => {
    const layers: string[] = [];
    for (let up = el.parentElement; up; up = up.parentElement) layers.unshift(getComputedStyle(up).backgroundColor);
    const own = getComputedStyle(el);
    const luminance = (top: string[]) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no canvas");
      const paint = (color: string) => {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
      };
      for (const layer of layers) paint(layer);
      context.globalAlpha = Number(own.opacity);
      for (const color of top) paint(color);
      const [r = 0, g = 0, b = 0] = [...context.getImageData(0, 0, 1, 1).data].map((channel) => {
        const s = channel / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [light = 0, dark = 0] = [luminance([own.backgroundColor]), luminance([own.color])].toSorted((a, b) => b - a);
    return (light + 0.05) / (dark + 0.05);
  });
