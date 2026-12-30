import { expect, test } from "@playwright/test";

import { API_URL, WIDGET_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { seed } from "./seed.ts";

// Widget targeting end to end: an admin sets the rules in Settings, and the
// script tag on their site shows and hides its launcher by them, asking the
// backend once per page load.

test("an admin's targeting rules decide where the launcher shows", async ({ browser }, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-widget-targeting.ts");
  const ada = await person(browser, testInfo, "Ada", email);
  const { page } = ada;
  const section = page.locator("section", { hasText: "Widget targeting" });

  await test.step("save rules in Settings", async () => {
    await signIn(ada);
    await page.goto(`/projects/${projectId}/settings`);
    await ada.say("keeps the widget off checkout, phones and free plans");
    await section.getByLabel("Hide on paths").fill("checkout");
    await section.getByLabel("Hide on paths").press("Enter");
    await expect(section.getByText("Path pattern must start with /")).toBeVisible();
    await section.getByLabel("Hide on paths").fill("/shop/checkout/**");
    await section.getByLabel("Hide on paths").press("Enter");
    await section.getByLabel("Mobile").uncheck();
    await section.getByRole("button", { name: "Add rule" }).click();
    await section.getByLabel("Segment field").fill("Plan");
    await section.getByLabel("Segment operator").click();
    await page.getByRole("option", { name: "does not equal" }).click();
    await section.getByLabel("Segment value").fill("Free");
    await section.getByLabel("Test a path").fill("/shop/checkout/pay");
    await section.getByRole("button", { name: "Test", exact: true }).click();
    await expect(section.getByRole("status")).toContainText("matches excluded path /shop/checkout/**");
    await section.getByRole("button", { name: "Save changes" }).click();
    await expect(section.getByRole("button", { name: "Saved" })).toBeVisible();

    await page.reload();
    await expect(section.getByRole("button", { name: "Remove excluded path /shop/checkout/**" })).toBeVisible();
    await expect(section.getByLabel("Mobile")).not.toBeChecked();
    await expect(section.getByLabel("Segment value")).toHaveValue("Free");
    await section.screenshot({ path: testInfo.outputPath("widget-targeting-settings.png") });
  });

  await test.step("the site's launcher follows them", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    // A page Playwright answers for has no address of its own, and Chromium
    // asks before such a page reaches localhost, where the backend is.
    await context.grantPermissions(["local-network-access"]);
    const site = await context.newPage();
    // The shop: every path of it the same page, with the script tag's source
    // as the widget's dev server has it (and the preamble its React wants).
    await site.route(`${WIDGET_URL}/shop/**`, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><title>Shop</title><h1>Shop</h1>
<script type="module">
  import refresh from "/@react-refresh";
  refresh.injectIntoGlobalHook(window);
  window.$RefreshReg$ = () => {};
  window.$RefreshSig$ = () => (type) => type;
</script>
<script type="module" src="/src/embed.ts" data-project="${projectKey}" data-endpoint="${API_URL}/ingest"></script>`,
      }),
    );
    // Whether the launcher was ever on the page, even for a frame.
    await site.addInitScript(() => {
      const seen = window as unknown as { launcherSeen: boolean };
      seen.launcherSeen = false;
      const look = () => {
        const button = document.getElementById("tellfix-widget")?.shadowRoot?.querySelector("button");
        if (button?.checkVisibility()) seen.launcherSeen = true;
        requestAnimationFrame(look);
      };
      look();
    });
    let asked = 0;
    site.on("request", (request) => {
      if (request.url().endsWith("/ingest/access")) asked += 1;
    });
    const launcher = site.getByRole("button", { name: "Send feedback" });
    const go = (path: string) => site.evaluate((to) => history.pushState({}, "", to), path);
    const plan = (value: string) =>
      site.evaluate((to) => window.Tellfix.setFields([{ label: "Plan", value: to }]), value);

    await site.goto(`${WIDGET_URL}/shop/home`);
    await expect(launcher).toBeVisible();
    await expect.poll(() => asked).toBe(1);

    await go("/shop/checkout/pay");
    await expect(launcher).toBeHidden();
    await site.goBack();
    await expect(launcher).toBeVisible();

    await site.setViewportSize({ width: 500, height: 800 });
    await expect(launcher).toBeHidden();
    await site.setViewportSize({ width: 1280, height: 800 });
    await expect(launcher).toBeVisible();

    await plan("free");
    await expect(launcher).toBeHidden();
    await plan("Pro");
    await expect(launcher).toBeVisible();
    expect(asked).toBe(1);

    // Loaded on a page it stays off: never up, not even until the answer.
    const answered = site.waitForResponse((response) => response.url().endsWith("/ingest/access"));
    await site.goto(`${WIDGET_URL}/shop/checkout/pay`);
    await answered;
    await site.keyboard.press("Alt+Shift+F");
    await site.waitForTimeout(500);
    expect(await site.evaluate(() => (window as unknown as { launcherSeen: boolean }).launcherSeen)).toBe(false);

    // The site's own button still opens it.
    await site.evaluate(() => window.Tellfix.open());
    await expect(site.getByRole("button", { name: /^Screenshot/ })).toBeVisible();
    await site.screenshot({ path: testInfo.outputPath("widget-targeting-opened.png") });
    await context.close();
  });
});

declare global {
  interface Window {
    Tellfix: { open(): void; setFields(fields: Array<{ label: string; value: string }>): void };
  }
}
