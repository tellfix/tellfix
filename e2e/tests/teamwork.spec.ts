import { expect, test } from "@playwright/test";

import { FAKE_TEAMWORK_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { sendReport } from "./report.ts";
import { runBackendScript, seed } from "./seed.ts";

// Teamwork end to end, against the local fake (backend/scripts/fake-teamwork.ts):
// a Customer signs in to Teamwork and approves the app, then picks the
// project and the task lists bugs and feature requests go to. Saving adds
// two signed webhooks to the project (task completed, task reopened). A
// report sent the way a host app sends it lands as a task in Bugs, its
// screenshot uploaded through a presigned URL and attached; completing the
// task in Teamwork resolves the report, and reopening the report in Tellfix
// reopens the task. The daily check recovers a missed completion after
// Teamwork disables the webhooks. Reconnecting restores a revoked token
// and resumes both webhooks.

const TASK_URL = new RegExp(`^${FAKE_TEAMWORK_URL}/app/tasks/\\d+$`);

test("a report becomes a Teamwork task, and its status syncs both ways", async ({ browser, request }, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-teamwork.ts");
  const grace = await person(browser, testInfo, "Grace", email);
  const { page } = grace;
  const card = page.locator("div.rounded-xl", { hasText: "Teamwork" }).last();

  await test.step("sign in", async () => {
    await grace.say("signs in with an emailed code");
    await signIn(grace);
  });

  await test.step("cancel on Teamwork's screen", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await page.getByRole("button", { name: "Teamwork", exact: true }).click();
    await grace.say("starts connecting Teamwork, then cancels on its screen");
    await card.getByRole("button", { name: "Connect Teamwork" }).click();
    await expect(
      page.getByRole("heading", { name: "Tellfix would like to access your Teamwork.com account" }),
    ).toBeVisible();
    await page.getByRole("link", { name: "Cancel" }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/settings\\?tab=destinations$`));
    await expect(card.getByText("Teamwork wasn't connected")).toBeVisible();
  });

  await test.step("approve the app", async () => {
    await grace.say("connects Teamwork and authorizes it");
    await card.getByRole("button", { name: "Connect Teamwork" }).click();
    await page.getByRole("link", { name: "Authorize" }).click();
    await expect(card.getByText("Teamwork connected. Pick a project below.")).toBeVisible();
    await expect(card.getByText("Demo User (Demo Co)")).toBeVisible();
  });

  await test.step("pick the project and task lists, and save", async () => {
    await grace.say("bugs go to the Bugs list; feature requests to Feature requests");
    // One active project: already chosen.
    await expect(card.getByRole("combobox", { name: "Project" })).toHaveText("Product");
    // the list opens in a portal, outside the card
    await card.getByRole("combobox", { name: "Bugs go to" }).click();
    await expect(page.getByRole("option", { name: "Shipped" })).toHaveCount(0);
    await page.getByRole("option", { name: "Bugs", exact: true }).click();
    // A list for feature requests is suggested by its name.
    await expect(card.getByRole("combobox", { name: "Feature requests go to" })).toHaveText("Feature requests");
    await expect(card.getByRole("checkbox")).toBeChecked();
    await card.getByRole("button", { name: "Send reports to Teamwork" }).click();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();

    await page.goto(`${FAKE_TEAMWORK_URL}/apps`);
    await grace.say("Teamwork has two signed webhooks on the project");
    await expect(page.getByText("Webhooks: 2 active, 0 inactive")).toBeVisible();
    await expect(page.getByText("TASK.COMPLETED (signed)")).toBeVisible();
    await expect(page.getByText("TASK.REOPENED (signed)")).toBeVisible();
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
  });

  await test.step("send a test report", async () => {
    await grace.say("sends a test report to see where it lands");
    await card.getByRole("button", { name: "Send a test report" }).click();
    await expect(card.getByText("Test report created")).toBeVisible();
    await expect(card.getByRole("link", { name: "see the task in Teamwork" })).toHaveAttribute("href", TASK_URL);
  });

  let issueId = "";
  await test.step("the app sends a report", async () => {
    await grace.say("a customer reports a problem from the app, with a screenshot");
    issueId = await sendReport(request, page, { projectKey, text: "Search returns nothing", site: "initech" });
  });

  let taskUrl = "";
  await test.step("it was filed in Teamwork, the screenshot attached", async () => {
    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await grace.say("sees the report was sent to Teamwork");
    const delivered = page.getByRole("link", { name: "Sent to Teamwork" });
    await expect(async () => {
      await page.reload();
      await expect(delivered).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    taskUrl = (await delivered.getAttribute("href")) ?? "";
    expect(taskUrl).toMatch(TASK_URL);

    await page.goto(taskUrl);
    await grace.say("opens the task: it is in Bugs, with the screenshot attached");
    await expect(page.getByRole("heading", { name: "Search returns nothing" })).toBeVisible();
    await expect(page.getByTestId("tasklist")).toHaveText("Bugs");
    await expect(page.getByTestId("status")).toHaveText("new");
    await expect(page.getByTestId("files").locator("img").first()).toHaveAttribute("src", /^\/files\//);
    await expect(page.getByRole("link", { name: "Open in Tellfix" })).toBeVisible();
  });

  await test.step("completing the task in Teamwork resolves the report", async () => {
    await grace.say("completes the task in Teamwork");
    await page.getByRole("button", { name: "Complete task" }).click();
    await expect(page.getByTestId("status")).toHaveText("completed");

    await grace.say("the report in Tellfix is resolved");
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

  await test.step("reopening the report reopens the task", async () => {
    await grace.say("reopens the report in Tellfix");
    await page.getByRole("button", { name: "Reopen", exact: true }).click();
    await expect(page.locator("ol", { hasText: "Reported" })).toContainText("changed status from Resolved to");
    await expect(page.getByRole("button", { name: "Reopen", exact: true })).toHaveCount(0);

    await grace.say("the task is open again in Teamwork");
    await expect(async () => {
      await page.goto(taskUrl);
      await expect(page.getByTestId("status")).toHaveText("reopened", { timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await test.step("the daily check recovers a completion Teamwork never sent", async () => {
    await page.goto(`${FAKE_TEAMWORK_URL}/apps`);
    await page.getByRole("button", { name: "Turn off webhooks" }).click();
    await expect(page.getByText("Webhooks: 0 active, 2 inactive")).toBeVisible();
    await page.goto(taskUrl);
    await page.getByRole("button", { name: "Complete task" }).click();
    await expect(page.getByTestId("status")).toHaveText("completed");
    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await expect(page.getByRole("button", { name: /^Resolve\b/ })).toBeVisible();

    runBackendScript("e2e-teamwork-recheck.ts");
    await page.reload();
    await expect(page.getByRole("button", { name: "Reopen", exact: true })).toBeVisible();
  });

  await test.step("revoking the app asks for a reconnect", async () => {
    await page.goto(`${FAKE_TEAMWORK_URL}/apps`);
    await grace.say("revokes Tellfix's access to Teamwork");
    await page.getByRole("button", { name: "Revoke access" }).click();
    await expect(page.getByText("Not connected.")).toBeVisible();
    await expect(page.getByText("Webhooks: 0 active, 2 inactive")).toBeVisible();

    await grace.say("the next report can't be sent, and Settings asks to reconnect");
    await sendReport(request, page, { projectKey, text: "Totals are rounded wrong", site: "initech" });
    await expect(async () => {
      await page.goto(`/projects/${projectId}/settings?tab=destinations`);
      await expect(card.getByText("Needs reconnecting")).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 15_000 });

    await grace.say("connects Teamwork again; the project and task lists stay picked");
    await card.getByRole("button", { name: "Reconnect Teamwork" }).click();
    await page.getByRole("link", { name: "Authorize" }).click();
    await expect(card.getByText("Teamwork connected. Pick a project below.")).toBeVisible();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
    await expect(card.getByRole("combobox", { name: "Bugs go to" })).toHaveText("Bugs");

    await grace.say("Teamwork's webhooks are on again");
    await expect(async () => {
      await page.goto(`${FAKE_TEAMWORK_URL}/apps`);
      await expect(page.getByText("Webhooks: 2 active, 0 inactive")).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await grace.context.close();
});
