import { expect, test } from "@playwright/test";

import { FAKE_CLICKUP_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { sendReport } from "./report.ts";
import { seed } from "./seed.ts";

// ClickUp end to end, against the local fake (backend/scripts/
// fake-clickup.ts): a Customer approves the app on ClickUp's own screen and
// picks a list, which adds a webhook for it. A report sent the way a host app
// sends it lands as a task with its screenshot attached; closing the task in
// ClickUp resolves the report, and reopening the report in Tellfix moves the
// task back. Revoking the app in ClickUp marks the connection, and
// connecting again brings it back. Stopping sending removes the webhook.

test("a report becomes a ClickUp task, and its status syncs both ways", async ({ browser, request }, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-clickup.ts");
  const grace = await person(browser, testInfo, "Grace", email);
  const { page } = grace;
  const card = page.locator("div.rounded-xl", { hasText: "ClickUp" }).last();

  await test.step("sign in", async () => {
    await grace.say("signs in with an emailed code");
    await signIn(grace);
  });

  await test.step("cancel on ClickUp's screen", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await card.getByRole("button", { name: "Configure" }).click();
    await grace.say("starts connecting ClickUp, then cancels on ClickUp's screen");
    await card.getByRole("button", { name: "Connect ClickUp" }).click();
    await expect(page.getByRole("heading", { name: "Tellfix wants to access your ClickUp account" })).toBeVisible();
    await page.getByRole("link", { name: "Cancel" }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/settings\\?tab=destinations$`));
    await expect(card.getByText("ClickUp wasn't connected")).toBeVisible();
  });

  await test.step("approve the app for the Workspace", async () => {
    await grace.say("connects ClickUp and allows the Acme Workspace");
    await card.getByRole("button", { name: "Connect ClickUp" }).click();
    await page.getByRole("link", { name: "Connect Workspace" }).click();
    await expect(card.getByText("ClickUp connected. Pick a list below.")).toBeVisible();
  });

  await test.step("pick the list and save", async () => {
    await grace.say("picks the Bugs list in the Engineering folder; resolved reports move to complete");
    // One Workspace and one space: already chosen.
    await expect(card.getByRole("combobox", { name: "Workspace", exact: true })).toHaveText("Acme");
    await expect(card.getByRole("combobox", { name: "Space", exact: true })).toHaveText("Product");
    // the list opens in a portal, outside the card
    await card.getByRole("combobox", { name: "List", exact: true }).click();
    await expect(page.getByRole("option", { name: "Inbox" })).toBeVisible();
    await page.getByRole("option", { name: "Engineering / Bugs" }).click();
    await expect(card.getByRole("combobox", { name: "New tasks start in" })).toHaveText("to do (the list's first)");
    await expect(card.getByRole("combobox", { name: "Resolved reports move to" })).toHaveText("complete");
    await card.getByRole("button", { name: "Send reports to ClickUp" }).click();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
  });

  await test.step("send a test report", async () => {
    await grace.say("sends a test report to see where it lands");
    await card.getByRole("button", { name: "Send a test report" }).click();
    await expect(card.getByText("Test report created")).toBeVisible();
    await expect(card.getByRole("link", { name: "see the task in ClickUp" })).toHaveAttribute(
      "href",
      new RegExp(`^${FAKE_CLICKUP_URL}/t/\\w+$`),
    );
  });

  let issueId = "";
  await test.step("the app sends a report", async () => {
    await grace.say("a customer reports a problem from the app, with a screenshot");
    issueId = await sendReport(request, page, {
      projectKey,
      text: "Coupon code is ignored at checkout",
      site: "hooli",
    });
  });

  let taskUrl = "";
  await test.step("it was filed in ClickUp, screenshot attached", async () => {
    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await grace.say("sees the report was sent to ClickUp");
    const delivered = page.getByRole("link", { name: "Sent to ClickUp" });
    await expect(async () => {
      await page.reload();
      await expect(delivered).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    taskUrl = (await delivered.getAttribute("href")) ?? "";
    expect(taskUrl).toMatch(new RegExp(`^${FAKE_CLICKUP_URL}/t/\\w+$`));

    await page.goto(taskUrl);
    await grace.say("opens the task: the screenshot is attached in ClickUp and shown in the description");
    await expect(page.getByRole("heading", { name: "Coupon code is ignored at checkout" })).toBeVisible();
    await expect(page.getByText("Attachments (1)")).toBeVisible();
    await expect(page.locator(".rich img").first()).toHaveAttribute("src", new RegExp(`^${FAKE_CLICKUP_URL}/files/`));
    await expect(page.getByText("TypeError: cart.total is undefined").first()).toBeVisible();
    await expect(page.getByTestId("status")).toHaveText("to do");
  });

  await test.step("closing the task in ClickUp resolves the report", async () => {
    await grace.say("sets the task to complete in ClickUp");
    await page.getByRole("button", { name: "complete" }).click();
    await expect(page.getByTestId("status")).toHaveText("complete");

    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await grace.say("the report in Tellfix is resolved");
    await expect(page.locator("ol", { hasText: "Reported" })).toContainText(
      "Tellfix changed status from New to Resolved",
    );
  });

  await test.step("reopening the report moves the task back", async () => {
    await grace.say("reopens the report in Tellfix");
    await page.getByRole("button", { name: "Reopen", exact: true }).click();
    await expect(page.locator("ol", { hasText: "Reported" })).toContainText("changed status from Resolved to");

    await grace.say("the task is back in to do");
    await expect(async () => {
      await page.goto(taskUrl);
      await expect(page.getByTestId("status")).toHaveText("to do", { timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await test.step("revoking the app in ClickUp asks for a reconnect", async () => {
    await page.goto(`${FAKE_CLICKUP_URL}/settings/apps`);
    await grace.say("revokes Tellfix's access in ClickUp");
    await page.getByRole("button", { name: "Revoke access" }).click();
    await expect(page.getByText("Not connected.")).toBeVisible();

    await grace.say("the next report can't be sent, and Settings asks to reconnect");
    await sendReport(request, page, { projectKey, text: "Totals are rounded wrong", site: "hooli" });
    await expect(async () => {
      await page.goto(`/projects/${projectId}/settings?tab=destinations`);
      await card.getByRole("button", { name: "Configure" }).click();
      await expect(card.getByText("Needs reconnecting")).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 15_000 });

    await grace.say("connects ClickUp again; the list stays picked");
    await card.getByRole("button", { name: "Reconnect ClickUp" }).click();
    await page.getByRole("link", { name: "Connect Workspace" }).click();
    await expect(card.getByText("ClickUp connected. Pick a list below.")).toBeVisible();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
    await expect(card.getByRole("combobox", { name: "List", exact: true })).toHaveText("Engineering / Bugs");
  });

  await test.step("stopping sending removes the list's webhook", async () => {
    await grace.say("stops sending this project's reports to ClickUp, and confirms");
    await card.getByRole("button", { name: "Stop sending" }).click();
    // The card asks before it stops: the second "Stop sending" is the confirmation.
    await card.getByRole("button", { name: "Stop sending" }).last().click();
    await expect(card.getByRole("button", { name: "Send reports to ClickUp" })).toBeVisible();
    await page.goto(`${FAKE_CLICKUP_URL}/settings/apps`);
    await expect(page.locator("#hooks")).toHaveText("0 webhooks.");
  });

  await grace.context.close();
});
