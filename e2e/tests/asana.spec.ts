import { expect, test } from "@playwright/test";

import { FAKE_ASANA_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { sendReport } from "./report.ts";
import { seed } from "./seed.ts";

// Asana end to end, against the local fake (backend/scripts/fake-asana.ts):
// a Customer approves the app on Asana's screen (OAuth 2.0 with PKCE and
// granular scopes) and picks a project and its sections. Saving adds a
// webhook to the project, through Asana's X-Hook-Secret handshake with the
// backend. The fake's access tokens last 30 seconds, so every call the
// backend makes refreshes first. A report sent the way a host app sends it
// lands as a task in the Bugs section, its screenshot uploaded and shown in
// the description; marking the task complete in Asana resolves the report,
// and reopening the report in Tellfix marks the task incomplete. Revoking
// the app marks the connection and removes its webhook, and connecting again
// brings both back.

test("a report becomes an Asana task, and its status syncs both ways", async ({ browser, request }, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-asana.ts");
  const dorothy = await person(browser, testInfo, "Dorothy", email);
  const { page } = dorothy;
  const card = page.locator("div.rounded-xl", { hasText: "Asana" }).last();

  await test.step("sign in", async () => {
    await dorothy.say("signs in with an emailed code");
    await signIn(dorothy);
  });

  await test.step("deny on Asana's screen", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await page.getByRole("button", { name: "Asana", exact: true }).click();
    await dorothy.say("starts connecting Asana, then denies it on Asana's screen");
    await card.getByRole("button", { name: "Connect Asana" }).click();
    await expect(page.getByRole("heading", { name: "Tellfix would like to access your Asana account" })).toBeVisible();
    await expect(page.getByText("webhooks:write")).toBeVisible();
    await page.getByRole("link", { name: "Deny" }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/settings\\?tab=destinations$`));
    await expect(card.getByText("Asana wasn't connected")).toBeVisible();
  });

  await test.step("approve the app", async () => {
    await dorothy.say("connects Asana and allows it");
    await card.getByRole("button", { name: "Connect Asana" }).click();
    await page.getByRole("link", { name: "Allow" }).click();
    await expect(card.getByText("Asana connected. Pick a project below.")).toBeVisible();
  });

  await test.step("pick the project and sections, and save", async () => {
    await dorothy.say("picks the Website project; bugs go to Bugs, feature requests to Feature requests");
    // One workspace: already chosen.
    await expect(card.getByRole("combobox", { name: "Workspace" })).toHaveText("Demo workspace");
    // the list opens in a portal, outside the card
    await card.getByRole("combobox", { name: "Project" }).click();
    await page.getByRole("option", { name: "Website" }).click();
    await card.getByRole("combobox", { name: "Bugs go to" }).click();
    await page.getByRole("option", { name: "Bugs" }).click();
    // A section for feature requests is suggested by its name.
    await expect(card.getByRole("combobox", { name: "Feature requests go to" })).toHaveText("Feature requests");
    await expect(card.getByRole("checkbox")).toBeChecked();
    await card.getByRole("button", { name: "Send reports to Asana" }).click();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();

    await page.goto(`${FAKE_ASANA_URL}/apps`);
    await dorothy.say("Asana has the webhook Tellfix added to the project");
    await expect(page.getByText("Webhooks: 1")).toBeVisible();
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
  });

  await test.step("send a test report", async () => {
    await dorothy.say("sends a test report to see where it lands");
    await card.getByRole("button", { name: "Send a test report" }).click();
    await expect(card.getByText("Test report created")).toBeVisible();
    await expect(card.getByRole("link", { name: "see the task in Asana" })).toHaveAttribute(
      "href",
      new RegExp(`^${FAKE_ASANA_URL}/1/\\d+/task/\\d+$`),
    );
  });

  let issueId = "";
  await test.step("the app sends a report", async () => {
    await dorothy.say("a customer reports a problem from the app, with a screenshot");
    issueId = await sendReport(request, page, {
      projectKey,
      text: "Coupon code is ignored at checkout",
      site: "hooli",
    });
  });

  let taskUrl = "";
  await test.step("it was filed in Asana, the screenshot in the description", async () => {
    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await dorothy.say("sees the report was sent to Asana");
    const delivered = page.getByRole("link", { name: "Sent to Asana" });
    await expect(async () => {
      await page.reload();
      await expect(delivered).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    taskUrl = (await delivered.getAttribute("href")) ?? "";
    expect(taskUrl).toMatch(new RegExp(`^${FAKE_ASANA_URL}/1/\\d+/task/\\d+$`));

    await page.goto(taskUrl);
    await dorothy.say("opens the task: it is in Bugs, with the screenshot uploaded and shown");
    await expect(page.getByRole("heading", { name: "Coupon code is ignored at checkout" })).toBeVisible();
    await expect(page.getByTestId("section")).toHaveText("Bugs");
    await expect(page.getByText("Attachments (1)")).toBeVisible();
    await expect(page.locator(".rich img").first()).toHaveAttribute("src", new RegExp(`^${FAKE_ASANA_URL}/files/`));
    await expect(page.getByRole("link", { name: "Open in Tellfix" })).toBeVisible();
    await expect(page.getByTestId("completed")).toHaveText("Incomplete");
  });

  await test.step("marking the task complete in Asana resolves the report", async () => {
    await dorothy.say("marks the task complete in Asana");
    await page.getByRole("button", { name: "Mark complete" }).click();
    await expect(page.getByTestId("completed")).toHaveText("Completed");

    await dorothy.say("the report in Tellfix is resolved");
    await expect(async () => {
      await page.goto(`/projects/${projectId}/issues/${issueId}`);
      await expect(page.locator("ol", { hasText: "Reported" })).toContainText(
        "Tellfix changed status from New to Resolved",
        { timeout: 1000 },
      );
      // Activity and the report load separately. The webhook can land between the two reads.
      await expect(page.getByRole("button", { name: "Reopen", exact: true })).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await test.step("reopening the report marks the task incomplete", async () => {
    await dorothy.say("reopens the report in Tellfix");
    await page.getByRole("button", { name: "Reopen", exact: true }).click();
    await expect(page.locator("ol", { hasText: "Reported" })).toContainText("changed status from Resolved to");

    await dorothy.say("the task is incomplete again");
    await expect(async () => {
      await page.goto(taskUrl);
      await expect(page.getByTestId("completed")).toHaveText("Incomplete", { timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await test.step("revoking the app asks for a reconnect", async () => {
    await page.goto(`${FAKE_ASANA_URL}/apps`);
    await dorothy.say("revokes Tellfix's access to Asana");
    await page.getByRole("button", { name: "Revoke access" }).click();
    await expect(page.getByText("Not connected.")).toBeVisible();
    await expect(page.getByText("Webhooks: 0")).toBeVisible();

    await dorothy.say("the next report can't be sent, and Settings asks to reconnect");
    await sendReport(request, page, { projectKey, text: "Totals are rounded wrong", site: "hooli" });
    await expect(async () => {
      await page.goto(`/projects/${projectId}/settings?tab=destinations`);
      await expect(card.getByText("Needs reconnecting")).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 15_000 });

    await dorothy.say("connects Asana again; the project and sections stay picked");
    await card.getByRole("button", { name: "Reconnect Asana" }).click();
    await page.getByRole("link", { name: "Allow" }).click();
    await expect(card.getByText("Asana connected. Pick a project below.")).toBeVisible();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
    await expect(card.getByRole("combobox", { name: "Project" })).toHaveText("Website");
    await expect(card.getByRole("combobox", { name: "Bugs go to" })).toHaveText("Bugs");

    await dorothy.say("Asana has the project's webhook again");
    await expect(async () => {
      await page.goto(`${FAKE_ASANA_URL}/apps`);
      await expect(page.getByText("Webhooks: 1")).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await dorothy.context.close();
});
