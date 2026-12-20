import { expect, test } from "@playwright/test";

import { FAKE_BASECAMP_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { sendReport } from "./report.ts";
import { seed } from "./seed.ts";

// Basecamp end to end, against the local fake (backend/scripts/fake-basecamp.ts):
// a Customer approves the app on Launchpad's screen and picks an account, a
// project and its to-do lists. Saving adds a webhook to the project, its
// address carrying a key only Tellfix knows. The fake's access tokens last
// 30 seconds, so every call the backend makes refreshes first. A report sent
// the way a host app sends it lands as a to-do in the Bugs list, its
// screenshot attached in the description; completing the to-do in Basecamp
// resolves the report, and reopening the report in Tellfix uncompletes the
// to-do. Revoking the app marks the connection; Basecamp turning the
// project's webhook off (as it does after ten failed deliveries) leaves sync
// one-way; connecting again brings both back.

const TODO_URL = new RegExp(`^${FAKE_BASECAMP_URL}/5550001/buckets/\\d+/todos/\\d+$`);

test("a report becomes a Basecamp to-do, and its status syncs both ways", async ({ browser, request }, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-basecamp.ts");
  const mary = await person(browser, testInfo, "Mary", email);
  const { page } = mary;
  const card = page.locator("div.rounded-xl", { hasText: "Basecamp" }).last();

  await test.step("sign in", async () => {
    await mary.say("signs in with an emailed code");
    await signIn(mary);
  });

  await test.step("decline on Launchpad's screen", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await card.getByRole("button", { name: "Configure" }).click();
    await mary.say("starts connecting Basecamp, then declines on its screen");
    await card.getByRole("button", { name: "Connect Basecamp" }).click();
    await expect(
      page.getByRole("heading", { name: "Tellfix would like to access your 37signals account" }),
    ).toBeVisible();
    await page.getByRole("link", { name: "No thanks" }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/settings\\?tab=destinations$`));
    await expect(card.getByText("Basecamp wasn't connected")).toBeVisible();
  });

  await test.step("approve the app", async () => {
    await mary.say("connects Basecamp and allows it");
    await card.getByRole("button", { name: "Connect Basecamp" }).click();
    await page.getByRole("link", { name: "Yes, I'll allow access" }).click();
    await expect(card.getByText("Basecamp connected. Pick a project below.")).toBeVisible();
  });

  await test.step("pick the account, project and lists, and save", async () => {
    await mary.say("picks the Website project; bugs go to Bugs, feature requests to Feature requests");
    // One Basecamp 4 account (the Classic one is left out): already chosen.
    await expect(card.getByRole("combobox", { name: "Account" })).toHaveText("Demo Co");
    // the list opens in a portal, outside the card
    await card.getByRole("combobox", { name: "Project" }).click();
    await expect(page.getByRole("option", { name: "Handbook" })).toHaveCount(0);
    await page.getByRole("option", { name: "Website" }).click();
    await card.getByRole("combobox", { name: "Bugs go to" }).click();
    await page.getByRole("option", { name: "Bugs" }).click();
    // A list for feature requests is suggested by its name.
    await expect(card.getByRole("combobox", { name: "Feature requests go to" })).toHaveText("Feature requests");
    await expect(card.getByRole("checkbox")).toBeChecked();
    await card.getByRole("button", { name: "Send reports to Basecamp" }).click();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();

    await page.goto(`${FAKE_BASECAMP_URL}/apps`);
    await mary.say("Basecamp has the webhook Tellfix added to the project");
    await expect(page.getByText("Webhooks: 1")).toBeVisible();
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await card.getByRole("button", { name: "Configure" }).click();
  });

  await test.step("send a test report", async () => {
    await mary.say("sends a test report to see where it lands");
    await card.getByRole("button", { name: "Send a test report" }).click();
    await expect(card.getByText("Test report created")).toBeVisible();
    await expect(card.getByRole("link", { name: "see the to-do in Basecamp" })).toHaveAttribute("href", TODO_URL);
  });

  let issueId = "";
  await test.step("the app sends a report", async () => {
    await mary.say("a customer reports a problem from the app, with a screenshot");
    issueId = await sendReport(request, page, { projectKey, text: "Invoice PDF is blank", site: "initech" });
  });

  let todoUrl = "";
  await test.step("it was filed in Basecamp, the screenshot in the description", async () => {
    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await mary.say("sees the report was sent to Basecamp");
    const delivered = page.getByRole("link", { name: "Sent to Basecamp" });
    await expect(async () => {
      await page.reload();
      await expect(delivered).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    todoUrl = (await delivered.getAttribute("href")) ?? "";
    expect(todoUrl).toMatch(TODO_URL);

    await page.goto(todoUrl);
    await mary.say("opens the to-do: it is in Bugs, with the screenshot attached");
    await expect(page.getByRole("heading", { name: "Invoice PDF is blank" })).toBeVisible();
    await expect(page.getByTestId("list")).toHaveText("Bugs");
    await expect(page.locator(".rich img").first()).toHaveAttribute("src", /^\/files\//);
    await expect(page.getByRole("link", { name: "Open in Tellfix" })).toBeVisible();
    await expect(page.getByTestId("completed")).toHaveText("Not completed");
  });

  await test.step("completing the to-do in Basecamp resolves the report", async () => {
    await mary.say("completes the to-do in Basecamp");
    await page.getByRole("button", { name: "Complete", exact: true }).click();
    await expect(page.getByTestId("completed")).toHaveText("Completed");

    await mary.say("the report in Tellfix is resolved");
    await expect(async () => {
      await page.goto(`/projects/${projectId}/issues/${issueId}`);
      await expect(page.locator("ol", { hasText: "Reported" })).toContainText(
        "Tellfix changed status from New to Resolved",
        { timeout: 1000 },
      );
      // The fake tells the webhook 200 ms after the change, so a load can
      // read the report before it moves and its history after: wait for
      // the report itself to be Resolved, not only its history.
      await expect(page.getByRole("button", { name: "Reopen", exact: true })).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await test.step("reopening the report uncompletes the to-do", async () => {
    await mary.say("reopens the report in Tellfix");
    await page.getByRole("button", { name: "Reopen", exact: true }).click();
    await expect(page.locator("ol", { hasText: "Reported" })).toContainText("changed status from Resolved to");
    await expect(page.getByRole("button", { name: "Reopen", exact: true })).toHaveCount(0);

    await mary.say("the to-do is not completed again");
    await expect(async () => {
      await page.goto(todoUrl);
      await expect(page.getByTestId("completed")).toHaveText("Not completed", { timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await test.step("revoking the app asks for a reconnect", async () => {
    await page.goto(`${FAKE_BASECAMP_URL}/apps`);
    await mary.say("revokes Tellfix's access to Basecamp");
    await page.getByRole("button", { name: "Revoke access" }).click();
    await expect(page.getByText("Not connected.")).toBeVisible();
    await mary.say("Basecamp turns the project's webhook off too, as after ten failed deliveries");
    await page.getByRole("button", { name: "Turn webhooks off" }).click();
    await expect(page.getByText("Webhooks: 0")).toBeVisible();

    await mary.say("the next report can't be sent, and Settings asks to reconnect");
    await sendReport(request, page, { projectKey, text: "Totals are rounded wrong", site: "initech" });
    await expect(async () => {
      await page.goto(`/projects/${projectId}/settings?tab=destinations`);
      await card.getByRole("button", { name: "Configure" }).click();
      await expect(card.getByText("Needs reconnecting")).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 15_000 });

    await mary.say("connects Basecamp again; the project and lists stay picked");
    await card.getByRole("button", { name: "Reconnect Basecamp" }).click();
    await page.getByRole("link", { name: "Yes, I'll allow access" }).click();
    await expect(card.getByText("Basecamp connected. Pick a project below.")).toBeVisible();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
    await expect(card.getByRole("combobox", { name: "Project" })).toHaveText("Website");
    await expect(card.getByRole("combobox", { name: "Bugs go to" })).toHaveText("Bugs");

    await mary.say("Basecamp has the project's webhook again");
    await expect(async () => {
      await page.goto(`${FAKE_BASECAMP_URL}/apps`);
      await expect(page.getByText("Webhooks: 1")).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await mary.context.close();
});
