import { expect, test } from "@playwright/test";

import { WIDGET_URL } from "../env.ts";

// The widget on a host page whose global CSS does its worst
// (widget/hostile.html): `div {}` and `body > *` rules that match the
// widget's host element, some `!important`, a transform that would trap its
// fixed panels, and loud inherited text styles. None of it should reach the
// widget: the launcher sits in its corner, the chooser opens on a click and
// reads in the widget's own type.

test("a host page's global CSS does not reach the widget", async ({ page }) => {
  await page.goto(`${WIDGET_URL}/hostile.html`);
  const launcher = page.getByRole("button", { name: "Send feedback" });
  await expect(launcher).toBeVisible();

  await test.step("the host element keeps its own box", async () => {
    const host = await page.locator("#tellfix-widget").evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        display: s.display,
        position: s.position,
        zIndex: s.zIndex,
        transform: s.transform,
        rotate: s.rotate,
        filter: s.filter,
        contain: s.contain,
        clipPath: s.clipPath,
        overflow: s.overflow,
        opacity: s.opacity,
        visibility: s.visibility,
        pointerEvents: s.pointerEvents,
        mixBlendMode: s.mixBlendMode,
        animationName: s.animationName,
        height: el.getBoundingClientRect().height,
      };
    });
    expect(host).toEqual({
      display: "block",
      position: "relative",
      zIndex: "2147483647",
      transform: "none",
      rotate: "none",
      filter: "none",
      contain: "none",
      clipPath: "none",
      overflow: "visible",
      opacity: "1",
      visibility: "visible",
      pointerEvents: "auto",
      mixBlendMode: "normal",
      animationName: "none",
      height: 0,
    });
  });

  await test.step("the launcher sits in the bottom-right corner", async () => {
    const box = await launcher.boundingBox();
    const viewport = page.viewportSize();
    expect(box && viewport).toBeTruthy();
    if (!box || !viewport) return;
    expect(box.width).toBe(48);
    expect(box.height).toBe(48);
    expect(viewport.width - (box.x + box.width)).toBeLessThan(40);
    expect(viewport.height - (box.y + box.height)).toBeLessThan(40);
  });

  await test.step("a click opens the chooser, in the widget's own type", async () => {
    // the page's body has pointer-events: none, which a real click would inherit
    await launcher.click();
    const option = page.getByText("Screenshot", { exact: true });
    await expect(option).toBeVisible();
    const text = await option.evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        fontStyle: s.fontStyle,
        fontSize: s.fontSize,
        fontWeight: s.fontWeight,
        textTransform: s.textTransform,
        letterSpacing: s.letterSpacing,
        wordSpacing: s.wordSpacing,
        textShadow: s.textShadow,
        textAlign: s.textAlign,
        whiteSpace: s.whiteSpace,
        direction: s.direction,
        color: s.color,
      };
    });
    expect(text).toMatchObject({
      fontStyle: "normal",
      fontSize: "14px",
      fontWeight: "700",
      textTransform: "none",
      wordSpacing: "0px",
      textShadow: "none",
      whiteSpace: "normal",
      direction: "ltr",
    });
    expect(["left", "start"]).toContain(text.textAlign);
    expect(text.color).not.toBe("rgb(221, 0, 0)");
    // the widget's own tracking, not the page's 0.4em
    expect(Number(text.letterSpacing.replace(/px$/, ""))).toBeLessThan(1);
  });

  // React mounts lazily on first open, so the root anchor appears once the
  // chooser is opened above.
  await test.step("the React root's anchor takes no room", async () => {
    const box = await page.locator("[data-tellfix-root]").evaluate((el) => ({
      display: getComputedStyle(el).display,
      height: el.getBoundingClientRect().height,
    }));
    expect(box).toEqual({ display: "none", height: 0 });
  });

  await test.step("the hidden attribute still hides it", async () => {
    await page.locator("#tellfix-widget").evaluate((el) => el.toggleAttribute("hidden", true));
    await expect(page.getByText("Screenshot", { exact: true })).toBeHidden();
    await page.locator("#tellfix-widget").evaluate((el) => el.toggleAttribute("hidden", false));
  });

  await test.step("the chooser is a full panel on screen, not an empty card", async () => {
    const panel = page.getByRole("button", { name: /Screenshot/ });
    const box = await panel.boundingBox();
    expect(box).toBeTruthy();
    if (!box) return;
    expect(box.height).toBeGreaterThan(40);
    expect(box.y).toBeGreaterThan(0);
  });
});
