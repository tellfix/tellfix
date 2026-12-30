import { execFileSync } from "node:child_process";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { backendEnv } from "../env.ts";
import { person, signIn } from "./people.ts";

// Triage end to end: one Customer works a project's reports from the Inbox to
// Done. The reports are seeded straight into the database the run's reset
// just created (backend/scripts/seed-e2e-triage.ts), as if the widget had sent
// them.

function seed(): { projectId: string; email: string } {
  const out = execFileSync("pnpm", ["exec", "tsx", "scripts/seed-e2e-triage.ts"], {
    cwd: join(import.meta.dirname, "../../backend"),
    env: { ...process.env, ...backendEnv },
    encoding: "utf8",
  });
  return JSON.parse(out.trim().split("\n").at(-1) ?? "") as { projectId: string; email: string };
}

const tab = (page: Page, name: string) => page.getByRole("button", { name: new RegExp(`^${name} \\d+$`) });
const activity = (page: Page) => page.locator("ol", { hasText: "Reported" });
// the list's rows, not a toast's (Sonner's toasts are list items too)
const rows = (page: Page) => page.locator("main").getByRole("listitem");
const heading = (page: Page, name: string) => page.getByRole("heading", { name });

test("a Customer triages reports from the Inbox to Done", async ({ browser }, testInfo) => {
  const { projectId, email } = seed();
  const ada = await person(browser, testInfo, "Ada", email);
  const { page } = ada;

  await test.step("sign in", async () => {
    await ada.say("signs in with an emailed code");
    await signIn(ada);
  });

  await test.step("new reports wait in the Inbox", async () => {
    await page.goto(`/projects/${projectId}`);
    await expect(tab(page, "Inbox")).toHaveAttribute("aria-pressed", "true");
    await ada.say("sees new reports waiting in the Inbox");
    await expect(tab(page, "Inbox")).toHaveText("Inbox 3");
    await expect(tab(page, "Open")).toHaveText("Open 2");
    await expect(tab(page, "Done")).toHaveText("Done 1");
    await expect(rows(page)).toHaveCount(3);

    await ada.say("rests the pointer on a report: it's fetched before she opens it");
    const fetched = page.waitForRequest((r) => /\/api\/issues\/[^/]+$/.test(new URL(r.url()).pathname));
    await page.getByRole("link", { name: /Typo in the onboarding/ }).hover();
    await fetched;
    // the whole row lights, tick box and all: the row, not its link, takes the hover
    const lit = await page
      .locator("main li", { hasText: "Typo in the onboarding" })
      .evaluate((li) => [
        getComputedStyle(li).backgroundColor,
        getComputedStyle(li.querySelector("a[data-row]") ?? li).backgroundColor,
      ]);
    expect(lit[0]).not.toBe("rgba(0, 0, 0, 0)");
    expect(lit[1]).toBe("rgba(0, 0, 0, 0)");
    await page.mouse.move(0, 0);
  });

  await test.step("work the list from the keyboard", async () => {
    const focusedRow = () => page.evaluate(() => document.activeElement?.closest("li")?.textContent ?? "");
    await ada.say("moves down the list with J, ticks a report with X, and opens one with Enter");
    await page.keyboard.press("j");
    await page.keyboard.press("j");
    expect(await focusedRow()).toContain("Chart labels overlap");
    await page.keyboard.press("x");
    await expect(page.getByText("1 selected", { exact: true })).toBeVisible();
    await page.keyboard.press("x");
    await expect(page.getByRole("toolbar", { includeHidden: true })).toHaveAttribute("data-state", "closed");
    await page.keyboard.press("Enter");
    await expect(heading(page, "Chart labels overlap on small screens")).toBeVisible();
    await ada.say("goes back: the list picks up at the report she left");
    // the report's own back link, not the sidebar's
    await page.locator("article").getByRole("link", { name: "Reports" }).click();
    await expect(tab(page, "Inbox")).toHaveText("Inbox 3");
    await expect.poll(focusedRow).toContain("Chart labels overlap");
    await ada.say("and the browser's own Back does the same");
    await page.getByRole("link", { name: /Typo in the onboarding email step/ }).click();
    await expect(heading(page, "Typo in the onboarding email step")).toBeVisible();
    await page.goBack();
    await expect(tab(page, "Inbox")).toHaveText("Inbox 3");
    await expect.poll(focusedRow).toContain("Typo in the onboarding email step");
  });

  await test.step("step through the Inbox, resolve one, and undo it", async () => {
    await page.getByRole("link", { name: /Save button does nothing/ }).click();
    await expect(heading(page, "Save button does nothing on the billing page")).toBeVisible();
    await expect(page.getByText("1 / 3")).toBeVisible();
    await ada.say("opens the newest report and steps through the Inbox with J and K");
    await page.keyboard.press("j");
    await expect(heading(page, "Chart labels overlap on small screens")).toBeVisible();
    await expect(page.getByText("2 / 3")).toBeVisible();
    await ada.say("hovers the arrows: each says what it does and its key");
    await page.getByRole("link", { name: "Next report" }).hover();
    await expect(page.getByRole("tooltip")).toHaveText("Next reportJ");
    // the next one, with a tooltip already up, shows at once
    await page.getByRole("link", { name: "Previous report" }).hover();
    await expect(page.getByRole("tooltip")).toHaveText("Previous reportK");
    await expect(page.getByRole("link", { name: "Previous report" })).toHaveAttribute("data-state", "instant-open");
    await page.mouse.move(0, 0);
    await page.keyboard.press("k");
    await expect(heading(page, "Save button does nothing on the billing page")).toBeVisible();
    await page.keyboard.press("j");
    await expect(heading(page, "Chart labels overlap on small screens")).toBeVisible();

    await ada.say("presses E: it's resolved, and the next report is already up");
    await page.keyboard.press("e");
    await expect(heading(page, "Typo in the onboarding email step")).toBeVisible();
    await expect(page.getByText("2 / 2")).toBeVisible();
    await expect(page.getByText("Resolved", { exact: true })).toBeVisible();

    await ada.say("changes her mind: Undo puts it back and returns to it");
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(heading(page, "Chart labels overlap on small screens")).toBeVisible();
    await expect(page.getByRole("button", { name: "New", exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Reports" }).first().click();
    await expect(tab(page, "Inbox")).toHaveText("Inbox 3");
  });

  await test.step("resolve two reports at once", async () => {
    await ada.say("ticks two reports and resolves them in one go");
    await page.getByRole("checkbox", { name: /Chart labels overlap/ }).check();
    await page.getByRole("checkbox", { name: /Typo in the onboarding/ }).check();
    await expect(page.getByText("2 selected", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Set status" }).click();
    await page.getByRole("menuitem", { name: "Resolved" }).click();
    await expect(tab(page, "Inbox")).toHaveText("Inbox 1");
    await expect(tab(page, "Done")).toHaveText("Done 3");
  });

  await test.step("accept the last one with the A shortcut", async () => {
    await page.getByRole("link", { name: /Save button does nothing/ }).click();
    await expect(heading(page, "Save button does nothing on the billing page")).toBeVisible();
    await ada.say("opens the last report in the Inbox and presses A to accept it");
    await expect(activity(page)).toBeVisible();
    await page.keyboard.press("a");
    await ada.say("nothing is left to triage, so it's back on the list");
    await expect(page.getByText("Accepted", { exact: true })).toBeVisible();
    await expect(tab(page, "Inbox")).toHaveText("Inbox 0");
    await expect(page.getByText(/Inbox zero/)).toBeVisible();
    await tab(page, "Open").click();
    await page.getByRole("link", { name: /Save button does nothing/ }).click();
    await expect(page.getByRole("button", { name: "Open", exact: true })).toBeVisible();
    await expect(activity(page)).toContainText("Ada Lovelace changed status from New to Open");
  });

  await test.step("make it urgent", async () => {
    await ada.say("sets its priority from the keyboard: P, then 1; every change is logged in Activity");
    await page.keyboard.press("p");
    await expect(page.getByRole("menuitemradio", { name: /No priority/ })).toContainText("5");
    await expect(page.getByRole("menuitemradio", { name: /No priority/ })).toBeChecked();
    await page.keyboard.press("1");
    await expect(page.getByRole("menu")).toBeHidden();
    await expect(page.getByRole("button", { name: "Urgent" })).toBeVisible();
    await expect(activity(page)).toContainText("changed priority from No priority to Urgent");
  });

  await test.step("close it as a duplicate, then reopen it", async () => {
    await ada.say("closes it as a duplicate (closing always asks why)");
    await page.getByRole("button", { name: "Open", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "Duplicate" }).click();
    const picker = page.getByRole("dialog", { name: "Merge into report" });
    await ada.say("is asked which report it duplicates, and can type to find it at once");
    await expect(picker.getByLabel("Search reports")).toBeFocused();
    await page.keyboard.type("csv");
    await expect(picker.getByRole("listitem")).toHaveCount(1);
    await expect(picker.getByRole("listitem")).toContainText("Export to CSV times out");
    await page.keyboard.press("Escape");
    await expect(picker).toBeHidden();
    await expect(page.getByRole("button", { name: "Open", exact: true })).toBeFocused();
    await ada.say("closes it without naming one");
    await page.keyboard.press("s");
    await page.getByRole("menuitemradio", { name: "Duplicate" }).click();
    await picker.getByRole("button", { name: "Close without linking" }).click();
    await expect(picker).toBeHidden();
    await expect(page.getByRole("button", { name: "Closed" })).toBeVisible();
    await expect(page.getByText("Duplicate", { exact: true })).toBeVisible();

    await ada.say("reopens it");
    await page.getByRole("button", { name: "Reopen" }).click();
    await expect(page.getByRole("button", { name: "Open", exact: true })).toBeVisible();
    await expect(activity(page)).toContainText("changed status from Closed to Open");
  });

  await test.step("the change survives a reload", async () => {
    await page.reload();
    await ada.say("reloads: still open and urgent, saved on the server");
    await expect(page.getByRole("button", { name: "Open", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Urgent" })).toBeVisible();
    await expect(activity(page).getByRole("listitem")).toHaveCount(7);
  });

  await test.step("the Inbox is empty and urgent work sorts first", async () => {
    await page.getByRole("link", { name: "Reports" }).first().click();
    await expect(tab(page, "Inbox")).toHaveText("Inbox 0");
    await ada.say("reaches Inbox zero; open work sorts urgent first");
    await page.keyboard.press("/");
    await expect(page.getByLabel("Search reports")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByLabel("Search reports")).not.toBeFocused();
    await tab(page, "Open").click();
    await page.getByRole("combobox", { name: "Sort" }).click();
    await page.getByRole("option", { name: "Priority" }).click();
    await expect(rows(page)).toHaveCount(3);
    await expect(rows(page).nth(0)).toContainText("Save button does nothing");
    await expect(rows(page).nth(1)).toContainText("Export to CSV");
    await expect(rows(page).nth(2)).toContainText("Dark mode toggle");
    // let the last frame sit in the video
    await page.waitForTimeout(1500);
  });

  await ada.context.close();
});
