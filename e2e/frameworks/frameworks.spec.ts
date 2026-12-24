import { expect, test } from "@playwright/test";

import { API_URL } from "../env.ts";
import { person, signIn } from "../tests/people.ts";
import { seed } from "../tests/seed.ts";
import { APPS } from "./apps.ts";
import { build, serve } from "./site.ts";

// The install guides end to end, one app per framework (apps.ts). Each test
// installs `@tellfix/web` into its app from the packed tarball (or pastes the
// script tag), builds the app for production and serves it. Then an End-user
// opens the widget from the app's own button, marks a screenshot and sends a
// report, and the Customer finds it in the dashboard with the End-user's name
// and the screenshot on it.

// The apps' servers are started and stopped as process groups (site.ts).
test.skip(process.platform === "win32", "needs process groups, which Windows has none of");

// eslint-disable-next-line vitest/prefer-each -- Playwright's test has no each
for (const app of APPS) {
  test(`${app.title}: a report sent from the app reaches the dashboard`, async ({ browser, page }, testInfo) => {
    const { projectId, projectKey, email } = seed("seed-e2e-frameworks.ts", { E2E_FRAMEWORK: app.name });
    const text = `The total is wrong on the ${app.title} page`;

    const dir = await test.step("install and build the app", () => build(app, projectKey, testInfo));
    const site = await test.step("serve its production build", () => serve(app, dir));
    try {
      // Anything the page logs as an error, or throws, fails the test.
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });

      await test.step("the widget is on the page", async () => {
        await page.goto(site.url);
        await expect(page.getByRole("heading", { level: 1, name: app.title })).toBeVisible();
        await expect(page.getByRole("button", { name: "Send feedback" })).toBeVisible();
        if (app.identified) await expect(page.locator(app.identified)).toBeAttached();
      });

      await test.step("the app's own button opens it", async () => {
        const opened =
          app.button === "chooser"
            ? page.getByRole("button", { name: /^Screenshot/ })
            : page.getByRole("button", { name: "Next", exact: true });
        // Until it shows: a server-rendered page can be clicked before its
        // own script has run.
        await expect(async () => {
          if (!(await opened.isVisible())) await page.getByRole("button", { name: "Report a bug" }).click();
          await expect(opened).toBeVisible({ timeout: 2_000 });
        }).toPass({ timeout: 30_000 });
        if (app.button === "chooser") await opened.click();
      });

      await test.step("mark the screenshot and send the report", async () => {
        await page.getByRole("button", { name: "Next", exact: true }).click();
        await expect(page.getByRole("img", { name: "Captured screenshot" })).toBeVisible();
        await page.getByRole("button", { name: "Prefer to type?" }).click();
        await page.getByPlaceholder("Describe what went wrong").fill(text);
        const ingest = page.waitForResponse(
          (res) => res.url() === `${API_URL}/ingest` && res.request().method() === "POST",
        );
        await page.getByRole("button", { name: "Send", exact: true }).click();
        expect((await ingest).status()).toBe(201);
        await expect(page.getByText("Thanks! Feedback sent.")).toBeVisible();
        expect(errors).toEqual([]);
      });
    } finally {
      await site.stop();
    }

    await test.step("the report is in the dashboard, from the signed-in user, with its screenshot", async () => {
      const ada = await person(browser, testInfo, "Ada", email);
      await signIn(ada);
      await ada.page.goto(`/projects/${projectId}`);
      await ada.say(`opens the report sent from the ${app.title} app`);
      await ada.page.getByRole("link", { name: new RegExp(text) }).click();
      await expect(ada.page.getByRole("heading", { name: text })).toBeVisible();
      await expect(ada.page.getByText("Ana Lima", { exact: true })).toBeVisible();
      await expect(ada.page.getByText(`ana@${app.name}.example`).first()).toBeVisible();
      const shot = ada.page.locator("figure img").first();
      await expect(shot).toBeVisible();
      await expect.poll(() => shot.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
      await ada.context.close();
    });
  });
}
