import { expect, test, type Page } from "@playwright/test";

import { WIDGET_URL } from "../env.ts";

// A full-page screenshot and a cropped one, on a page that is hard to stitch
// (widget/tall.html), read back pixel by pixel from the report that is sent.

// For the scrollbars the first test styles: Playwright hides them all.
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

interface Sent {
  region?: { x: number; y: number; width: number; height: number };
  metadata: { selector?: string };
  screenshot?: Blob;
}

/** The size of the sent screenshot, and the blue of its pixels at `points`. */
function sentShot(page: Page, points: [number, number][]) {
  return page.evaluate(async (at) => {
    const [report] = (window as unknown as { sent: Sent[] }).sent;
    if (!report?.screenshot) throw new Error("no screenshot was sent");
    const bitmap = await createImageBitmap(report.screenshot);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no canvas");
    ctx.drawImage(bitmap, 0, 0);
    const blue = at.map(([x, y]) => ctx.getImageData(x, y, 1, 1).data[2]);
    // How often the colour changes along the middle of the card number: over
    // fifty times across its digits, and at most once a block once pixelated.
    const card = bitmap.height > 3300 ? ctx.getImageData(600, 3250, bitmap.width - 600, 1).data : [];
    let edges = 0;
    for (let i = 4; i < card.length; i += 4) if (Math.abs((card[i] ?? 0) - (card[i - 4] ?? 0)) > 60) edges++;
    return {
      size: [bitmap.width, bitmap.height],
      blue,
      edges,
      region: report.region,
      selector: report.metadata.selector,
    };
  }, points);
}

async function drag(page: Page, from: [number, number], to: [number, number]) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 5 });
  await page.mouse.up();
}

async function send(page: Page) {
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByText("Prefer to type?").click();
  await page.getByRole("textbox").first().fill("This is wrong");
  await page.getByRole("button", { name: /^Send/ }).first().click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { sent: Sent[] }).sent.length)).toBe(1);
}

async function choose(page: Page, name: string | RegExp) {
  await page.getByRole("button", { name: "Send feedback" }).click();
  await page.getByRole("button", { name }).click();
}

const snapshot = (page: Page) => page.getByText("This is a snapshot of the page");

test("a full page is stitched in order, and a blur lands on what it covers", async ({ page }) => {
  await page.goto(`${WIDGET_URL}/tall.html`);
  // Scrollbars that take room, wherever this runs: the page's here, and the
  // markup canvas's below. Neither may move what is drawn.
  await page.addStyleTag({ content: "html::-webkit-scrollbar { width: 15px; }" });
  expect(await page.evaluate(() => document.documentElement.clientWidth)).toBe(1265);
  await page.evaluate(() => window.scrollTo({ top: 900, behavior: "instant" }));
  await choose(page, "Full page");
  await expect(page.getByRole("application").getByText("Freezing the page…")).toBeVisible();
  await expect(snapshot(page)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Next", exact: true })).toBeEnabled();

  // The page is back where the user had it, with its header as it was.
  expect(await page.evaluate(() => window.scrollY)).toBe(900);
  expect(await page.locator("header").getAttribute("style")).toBeFalsy();

  // The wheel scrolls the picture, not the page under it. The card is the
  // band from 3200 to 3300: header, 15 rows, the sticky heading, 15 rows.
  await page.mouse.move(600, 300);
  await page.mouse.wheel(0, 3000);
  const canvas = page.locator("[data-tellfix-markup-scroll]");
  await expect.poll(() => canvas.evaluate((el) => el.scrollTop)).toBe(3000);
  expect(await page.evaluate(() => window.scrollY)).toBe(900);
  await canvas.evaluate((el) => {
    const style = document.createElement("style");
    style.textContent = "[data-tellfix-markup-scroll]::-webkit-scrollbar { width: 15px; }";
    el.getRootNode().appendChild(style);
  });
  expect(await canvas.evaluate((el) => el.clientWidth)).toBe(1250);
  await page.keyboard.press("b");
  await drag(page, [700, 195], [1240, 305]);
  await send(page);

  const bands = Array.from({ length: 38 }, (_, i): [number, number] => [20, i * 100 + 50]);
  const shot = await sentShot(page, bands);
  const row = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);
  expect(shot.size).toEqual([1280, 3800]);
  expect(shot.blue).toEqual([255, ...row(0, 15), 200, ...row(15, 30), 255, ...row(30, 35)]);
  expect(shot.edges).toBeLessThan(25);
  expect(shot.region).toEqual(expect.objectContaining({ x: 700, y: 3195, width: 540, height: 110 }));
  expect(shot.selector).toContain("#card");
});

test("a cropped screenshot sends only what was kept", async ({ page }) => {
  await page.goto(`${WIDGET_URL}/tall.html`);
  await choose(page, /^Screenshot/);
  // Well under the 6 seconds an image that never loads is given: the page has
  // one, in a closed menu.
  await expect(snapshot(page)).toBeVisible({ timeout: 4_000 });
  await page.keyboard.press("x");
  await drag(page, [100, 210], [500, 390]);
  await send(page);

  const shot = await sentShot(page, [
    [10, 10],
    [10, 170],
  ]);
  expect(shot.size).toEqual([400, 180]);
  expect(shot.blue).toEqual([1, 2]);
  expect(shot.region).toBeUndefined();
});

test("a crop is drawn, and its corner moved, by clicks alone", async ({ page }) => {
  await page.goto(`${WIDGET_URL}/tall.html`);
  await choose(page, /^Screenshot/);
  await expect(snapshot(page)).toBeVisible({ timeout: 4_000 });
  await page.keyboard.press("x");
  await page.mouse.click(100, 210);
  await page.mouse.click(400, 350);

  // The corner is picked up with another tool on, by a click that wobbles.
  await page.keyboard.press("v");
  await page.mouse.move(400, 350);
  await page.mouse.down();
  await page.mouse.move(401, 351);
  await page.mouse.up();
  await page.mouse.click(500, 390);
  await send(page);

  const shot = await sentShot(page, [
    [10, 10],
    [10, 170],
  ]);
  expect(shot.size).toEqual([400, 180]);
  expect(shot.blue).toEqual([1, 2]);
});

test("cancelling a full-page capture gives the page straight back", async ({ page }) => {
  await page.goto(`${WIDGET_URL}/tall.html`);
  await page.evaluate(() => window.scrollTo({ top: 900, behavior: "instant" }));
  await choose(page, "Full page");
  await expect.poll(() => page.evaluate(() => window.scrollY)).not.toBe(900);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("application").getByText("Freezing the page…")).toBeHidden();
  expect(await page.evaluate(() => window.scrollY)).toBe(900);
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => window.scrollY)).toBe(900);
  expect(await page.locator("header").getAttribute("style")).toBeFalsy();
});
