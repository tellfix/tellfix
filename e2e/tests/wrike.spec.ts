import { expect, test } from "@playwright/test";

import { FAKE_WRIKE_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { sendReport } from "./report.ts";
import { seed } from "./seed.ts";

// Wrike end to end, against the local fake (backend/scripts/fake-wrike.ts):
// a Customer approves the app on Wrike's screen and picks a space and the
// folders bugs and feature requests go to. Saving adds a webhook to each
// folder, which Wrike checks with a signed handshake first. The fake's
// access tokens last 30 seconds, so every call the backend makes refreshes
// first, and every refresh voids the refresh token it used. A report sent the
// way a host app sends it lands as a task in Bugs (on its own Bug tracking
// workflow), its screenshot attached; moving the task to Shipped in Wrike
// resolves the report, and reopening the report in Tellfix moves the task
// back to the workflow's Active status. Revoking the app marks the
// connection; Wrike suspending the webhooks (as it does after failed
// deliveries) leaves sync one-way; connecting again brings both back.

const TASK_URL = new RegExp(`^${FAKE_WRIKE_URL}/open\\.htm\\?id=\\d+$`);

test("a report becomes a Wrike task, and its status syncs both ways", async ({ browser, request }, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-wrike.ts");
  const dorothy = await person(browser, testInfo, "Dorothy", email);
  const { page } = dorothy;
  const card = page.locator("div.rounded-xl", { hasText: "Wrike" }).last();

  await test.step("sign in", async () => {
    await dorothy.say("signs in with an emailed code");
    await signIn(dorothy);
  });

  await test.step("decline on Wrike's screen", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await card.getByRole("button", { name: "Configure" }).click();
    await dorothy.say("starts connecting Wrike, then declines on its screen");
    await card.getByRole("button", { name: "Connect Wrike" }).click();
    await expect(page.getByRole("heading", { name: "Tellfix wants to access your Wrike account" })).toBeVisible();
    await page.getByRole("link", { name: "Deny" }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/settings\\?tab=destinations$`));
    await expect(card.getByText("Wrike wasn't connected")).toBeVisible();
  });

  await test.step("approve the app", async () => {
    await dorothy.say("connects Wrike and accepts");
    await card.getByRole("button", { name: "Connect Wrike" }).click();
    await page.getByRole("link", { name: "Accept" }).click();
    await expect(card.getByText("Wrike connected. Pick a space below.")).toBeVisible();
    await expect(card.getByText("Demo User (Demo Co)")).toBeVisible();
  });

  await test.step("pick the space and folders, and save", async () => {
    await dorothy.say("bugs go to the Bugs folder; feature requests to Web / Ideas");
    // One space: already chosen.
    await expect(card.getByRole("combobox", { name: "Space" })).toHaveText("Product");
    // the list opens in a portal, outside the card
    await card.getByRole("combobox", { name: "Bugs go to" }).click();
    await expect(page.getByRole("option", { name: "Roadmap (project)" })).toBeVisible();
    await page.getByRole("option", { name: "Bugs", exact: true }).click();
    // A folder for feature requests is suggested by its name.
    await expect(card.getByRole("combobox", { name: "Feature requests go to" })).toHaveText("Web / Ideas");
    await expect(card.getByRole("checkbox")).toBeChecked();
    await card.getByRole("button", { name: "Send reports to Wrike" }).click();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();

    await page.goto(`${FAKE_WRIKE_URL}/apps`);
    await dorothy.say("Wrike has a webhook on each folder, each through the handshake");
    await expect(page.getByText("Webhooks: 2 active, 0 suspended")).toBeVisible();
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await card.getByRole("button", { name: "Configure" }).click();
  });

  await test.step("send a test report", async () => {
    await dorothy.say("sends a test report to see where it lands");
    await card.getByRole("button", { name: "Send a test report" }).click();
    await expect(card.getByText("Test report created")).toBeVisible();
    await expect(card.getByRole("link", { name: "see the task in Wrike" })).toHaveAttribute("href", TASK_URL);
  });

  let issueId = "";
  await test.step("the app sends a report", async () => {
    await dorothy.say("a customer reports a problem from the app, with a screenshot");
    issueId = await sendReport(request, page, { projectKey, text: "Export button does nothing", site: "hooli" });
  });

  let taskUrl = "";
  await test.step("it was filed in Wrike, the screenshot attached", async () => {
    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await dorothy.say("sees the report was sent to Wrike");
    const delivered = page.getByRole("link", { name: "Sent to Wrike" });
    await expect(async () => {
      await page.reload();
      await expect(delivered).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    taskUrl = (await delivered.getAttribute("href")) ?? "";
    expect(taskUrl).toMatch(TASK_URL);

    await page.goto(taskUrl);
    await dorothy.say("opens the task: it is in Bugs, in Triage, with the screenshot attached");
    await expect(page.getByRole("heading", { name: "Export button does nothing" })).toBeVisible();
    await expect(page.getByTestId("folder")).toHaveText("Bugs");
    await expect(page.getByTestId("status")).toHaveText("Triage");
    await expect(page.getByTestId("attachments").locator("img").first()).toHaveAttribute("src", /^\/files\//);
    await expect(page.getByRole("link", { name: "Open in Tellfix" })).toBeVisible();
  });

  await test.step("moving the task to Shipped in Wrike resolves the report", async () => {
    await dorothy.say("moves the task to Shipped, a Completed status of its workflow");
    await page.getByRole("button", { name: "Shipped", exact: true }).click();
    await expect(page.getByTestId("group")).toHaveText("Completed");

    await dorothy.say("the report in Tellfix is resolved");
    await expect(async () => {
      await page.goto(`/projects/${projectId}/issues/${issueId}`);
      await expect(page.locator("ol", { hasText: "Reported" })).toContainText(
        "Tellfix changed status from New to Resolved",
        { timeout: 1000 },
      );
      // The fake tells the webhook a moment after the change, so a load can
      // read the report before it moves and its history after: wait for
      // the report itself to be Resolved, not only its history.
      await expect(page.getByRole("button", { name: "Reopen", exact: true })).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await test.step("reopening the report moves the task back to an Active status", async () => {
    await dorothy.say("reopens the report in Tellfix");
    await page.getByRole("button", { name: "Reopen", exact: true }).click();
    await expect(page.locator("ol", { hasText: "Reported" })).toContainText("changed status from Resolved to");
    await expect(page.getByRole("button", { name: "Reopen", exact: true })).toHaveCount(0);

    await dorothy.say("the task is in Fixing, the workflow's Active status");
    await expect(async () => {
      await page.goto(taskUrl);
      await expect(page.getByTestId("status")).toHaveText("Fixing", { timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await expect(page.getByTestId("group")).toHaveText("Active");
  });

  await test.step("revoking the app asks for a reconnect", async () => {
    await page.goto(`${FAKE_WRIKE_URL}/apps`);
    await dorothy.say("revokes Tellfix's access to Wrike");
    await page.getByRole("button", { name: "Revoke access" }).click();
    await expect(page.getByText("Not connected.")).toBeVisible();
    await dorothy.say("Wrike suspends the folders' webhooks too, as after failed deliveries");
    await page.getByRole("button", { name: "Suspend webhooks" }).click();
    await expect(page.getByText("Webhooks: 0 active, 2 suspended")).toBeVisible();

    await dorothy.say("the next report can't be sent, and Settings asks to reconnect");
    await sendReport(request, page, { projectKey, text: "Totals are rounded wrong", site: "hooli" });
    await expect(async () => {
      await page.goto(`/projects/${projectId}/settings?tab=destinations`);
      await card.getByRole("button", { name: "Configure" }).click();
      await expect(card.getByText("Needs reconnecting")).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 15_000 });

    await dorothy.say("connects Wrike again; the space and folders stay picked");
    await card.getByRole("button", { name: "Reconnect Wrike" }).click();
    await page.getByRole("link", { name: "Accept" }).click();
    await expect(card.getByText("Wrike connected. Pick a space below.")).toBeVisible();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
    await expect(card.getByRole("combobox", { name: "Bugs go to" })).toHaveText("Bugs");

    await dorothy.say("Wrike's webhooks are on again");
    await expect(async () => {
      await page.goto(`${FAKE_WRIKE_URL}/apps`);
      await expect(page.getByText("Webhooks: 2 active, 0 suspended")).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await dorothy.context.close();
});
