import { expect, test } from "@playwright/test";

import { person, signIn } from "./people.ts";
import { sendReport } from "./report.ts";
import { seed } from "./seed.ts";

// Saved views end to end: a Customer saves the filters they are looking at,
// opens them again from the sidebar, changes them, and removes the view.

test("a Customer saves, reopens, changes, and deletes a view of Reports", async ({ browser, request }, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-saved-views.ts");
  const ada = await person(browser, testInfo, "Ada", email);
  const { page } = ada;
  const base = `/projects/${projectId}`;
  const sidebar = page.getByRole("navigation", { name: "Project navigation", exact: true });
  const bar = page.getByTestId("active-view-bar");
  const search = page.getByPlaceholder(/^Search/);
  const nameInput = page.getByPlaceholder("e.g. Critical crashes");

  await test.step("sign in, with two reports waiting", async () => {
    await sendReport(request, page, { projectKey, text: "Coupon box rejects every code", site: "views" });
    await sendReport(request, page, { projectKey, text: "Cart total is wrong", site: "views" });
    await signIn(ada);
  });

  await test.step("New view, clicked in Settings, opens the form on Reports", async () => {
    await page.goto(`${base}/settings`);
    await ada.say("makes a view from the sidebar, while in Settings");
    await sidebar.getByRole("button", { name: "New view" }).click();
    await expect(nameInput).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(nameInput).toBeHidden();
  });

  await test.step("save what the search shows as a Team view", async () => {
    await search.fill("coupon");
    await expect(page.locator("main").getByRole("listitem")).toHaveCount(1);
    await ada.say("saves the search as a Team view");
    await page.getByRole("button", { name: "Save view" }).click();
    await nameInput.fill("Coupon trouble");
    await page.getByRole("button", { name: "Team", exact: true }).click();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(bar).toContainText("Coupon trouble");
    await expect(bar).not.toContainText("Modified");
    await expect(sidebar.getByRole("link", { name: /Coupon trouble/ })).toHaveAttribute("aria-current", "page");
  });

  await test.step("change it, and find the change after a reload", async () => {
    await page.getByRole("button", { name: /^With errors/ }).click();
    await expect(bar).toContainText("Modified");
    await bar.getByRole("button", { name: "Update view" }).click();
    await expect(bar).not.toContainText("Modified");
    await page.goto(base);
    await expect(search).toHaveValue("");
    await sidebar.getByRole("link", { name: /Coupon trouble/ }).click();
    await expect(search).toHaveValue("coupon");
    await expect(page).toHaveURL(/filter=errors/);
    await expect(bar).not.toContainText("Modified");
  });

  await test.step("Settings and back keeps the view; Reports again leaves it", async () => {
    await sidebar.getByRole("link", { name: "Settings" }).click();
    await expect(bar).toBeHidden();
    await sidebar.getByRole("link", { name: /^Reports/ }).click();
    await expect(bar).toContainText("Coupon trouble");
    await sidebar.getByRole("link", { name: /^Reports/ }).click();
    await expect(bar).toBeHidden();
    await expect(search).toHaveValue("");
    await sidebar.getByRole("link", { name: /Coupon trouble/ }).click();
  });

  await test.step("rename it", async () => {
    await ada.say("renames the view");
    await bar.getByRole("button", { name: "View actions" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const rename = page.getByLabel("Rename view");
    await expect(rename).toBeFocused();
    await rename.fill("Coupon bugs");
    await page.keyboard.press("Enter");
    await expect(bar).toContainText("Coupon bugs");
    await expect(sidebar.getByRole("link", { name: /Coupon bugs/ })).toBeVisible();
    await expect(bar.getByRole("button", { name: "View actions" })).toBeFocused();
  });

  await test.step("save a changed view as a new one", async () => {
    await page
      .getByRole("group", { name: "Filter reports", exact: true })
      .getByRole("button", { name: /^All/ })
      .click();
    await bar.getByRole("button", { name: "Save as new" }).click();
    await expect(nameInput).toHaveValue("Coupon bugs copy");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(bar).toContainText("Coupon bugs copy");
    await expect(bar).toContainText("Personal");
    await sidebar.getByRole("link", { name: "Coupon bugs Team" }).click();
    await expect(page).toHaveURL(/filter=errors/);
  });

  await test.step("delete it, and keep the reports", async () => {
    await bar.getByRole("button", { name: "View actions" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByRole("button", { name: "Delete view" }).click();
    await expect(bar).toBeHidden();
    await expect(sidebar.getByRole("link", { name: /Coupon/ })).toHaveCount(1);
    await page.goto(base);
    await expect(page.locator("main").getByRole("listitem")).toHaveCount(2);
  });

  await ada.context.close();
});
