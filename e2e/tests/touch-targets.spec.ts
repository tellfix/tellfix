import { expect, test, type Locator, type Page } from "@playwright/test";

import { WIDGET_URL } from "../env.ts";

// The drawing and recording bars under a finger: every button at least 44px
// and on screen, from a small phone to a tablet, held either way.

test.use({ hasTouch: true, isMobile: true });

const SCREENS = [
  { width: 320, height: 640 },
  { width: 390, height: 844 },
  { width: 667, height: 375 },
  { width: 768, height: 1024 },
];

async function choose(page: Page, name: RegExp) {
  await page.goto(`${WIDGET_URL}/tall.html`);
  await page.getByRole("button", { name: "Send feedback" }).tap();
  await page.getByRole("button", { name }).first().tap();
}

/** The buttons of the bar `button` is in that are off screen or under `min` px. */
const badButtons = (button: Locator, min = 44) =>
  button.evaluate(
    (el, min) =>
      [...(el.parentElement?.querySelectorAll("button") ?? [])]
        .filter((b) => {
          const r = b.getBoundingClientRect();
          const onScreen = r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
          return !onScreen || r.width < min || r.height < min;
        })
        .map((b) => b.getAttribute("aria-label") ?? b.textContent),
    min,
  );

for (const viewport of SCREENS) {
  test.describe(`at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test("the markup bar fits, and the page's end scrolls clear of it", async ({ page }) => {
      await choose(page, /Full page/);
      const next = page.getByRole("button", { name: "Next", exact: true });
      await expect(next).toBeEnabled({ timeout: 20_000 });
      expect(await badButtons(next)).toEqual([]);
      const gap = await next.evaluate((el) => {
        const root = el.getRootNode() as ShadowRoot;
        const scroller = root.querySelector("[data-tellfix-markup-scroll]");
        if (!scroller?.firstElementChild || !el.parentElement) throw new Error("no full page");
        scroller.scrollTop = scroller.scrollHeight;
        return el.parentElement.getBoundingClientRect().top - scroller.firstElementChild.getBoundingClientRect().bottom;
      });
      expect(gap).toBeGreaterThanOrEqual(-1);
    });

    test("the recording bar fits", async ({ page }) => {
      await choose(page, /Record/);
      const stop = page.getByRole("button", { name: "Stop", exact: true });
      await expect(stop).toBeVisible();
      expect(await badButtons(stop)).toEqual([]);
    });
  });
}

// Just too wide for the bar to wrap, where its buttons are at their narrowest.
test.describe("with a mouse, at 520x600", () => {
  test.use({ viewport: { width: 520, height: 600 }, hasTouch: false, isMobile: false });

  test("the markup bar keeps every button at least 24px", async ({ page }) => {
    await page.goto(`${WIDGET_URL}/tall.html`);
    await page.getByRole("button", { name: "Send feedback" }).click();
    await page
      .getByRole("button", { name: /Full page/ })
      .first()
      .click();
    const next = page.getByRole("button", { name: "Next", exact: true });
    await expect(next).toBeEnabled({ timeout: 20_000 });
    expect(await badButtons(next, 24)).toEqual([]);
  });
});
