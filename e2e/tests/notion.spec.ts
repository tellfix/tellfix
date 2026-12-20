import { expect, test } from "@playwright/test";

import { FAKE_NOTION_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { sendReport } from "./report.ts";
import { seed } from "./seed.ts";

// Notion end to end, against the local fake (backend/scripts/fake-notion.ts):
// a Customer approves the public integration on Notion's screen, picks the
// database it shared, and maps its properties (the title, Status with Done
// as done, the type and priority). The fake's access tokens last 30
// seconds, so every call the backend makes refreshes first, and each
// refresh rotates the refresh token. A report sent the way a host app sends
// it lands as a page, its screenshot uploaded through Notion's File Upload
// API; setting the page's status to Done in Notion resolves the report
// through the signed webhook, and reopening the report in Tellfix sets it
// back. Removing the connection in Notion marks it, and connecting again
// brings it back.

test("a report becomes a Notion page, and its status syncs both ways", async ({ browser, request }, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-notion.ts");
  const katherine = await person(browser, testInfo, "Katherine", email);
  const { page } = katherine;
  const card = page.locator("div.rounded-xl", { hasText: "Notion" }).last();

  await test.step("sign in", async () => {
    await katherine.say("signs in with an emailed code");
    await signIn(katherine);
  });

  await test.step("cancel on Notion's screen", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await card.getByRole("button", { name: "Configure" }).click();
    await katherine.say("starts connecting Notion, then cancels on Notion's screen");
    await card.getByRole("button", { name: "Connect Notion" }).click();
    await expect(page.getByRole("heading", { name: "Tellfix wants to connect to Demo workspace" })).toBeVisible();
    await page.getByRole("link", { name: "Cancel" }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/settings\\?tab=destinations$`));
    await expect(card.getByText("Notion wasn't connected")).toBeVisible();
  });

  await test.step("approve the integration", async () => {
    await katherine.say("connects Notion and allows access to its databases");
    await card.getByRole("button", { name: "Connect Notion" }).click();
    await page.getByRole("link", { name: "Allow access" }).click();
    await expect(card.getByText("Notion connected. Pick a database below.")).toBeVisible();
    await expect(card.getByText("Demo workspace")).toBeVisible();
  });

  await test.step("pick the database and map its properties, and save", async () => {
    await katherine.say("picks the Bug tracker; Tellfix suggests the mapping from its properties");
    // the list opens in a portal, outside the card
    await card.getByRole("combobox", { name: "Database" }).click();
    await page.getByRole("option", { name: "Bug tracker" }).click();
    await expect(card.getByRole("combobox", { name: "Title goes in" })).toHaveText("Task name");
    await expect(card.getByRole("combobox", { name: "Status", exact: true })).toHaveText("Status");
    await expect(card.getByRole("combobox", { name: "Done means" })).toHaveText("Done");
    await expect(card.getByRole("combobox", { name: "New pages start as" })).toHaveText("Not started");
    await expect(card.getByRole("combobox", { name: "Kind goes in" })).toHaveText("Type");
    await expect(card.getByRole("combobox", { name: "Importance goes in" })).toHaveText("Priority");
    await expect(card.getByRole("checkbox")).toBeChecked();
    await card.getByRole("button", { name: "Send reports to Notion" }).click();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
  });

  await test.step("send a test report", async () => {
    await katherine.say("sends a test report to see where it lands");
    await card.getByRole("button", { name: "Send a test report" }).click();
    await expect(card.getByText("Test report created")).toBeVisible();
    await expect(card.getByRole("link", { name: "see the page in Notion" })).toHaveAttribute(
      "href",
      new RegExp(`^${FAKE_NOTION_URL}/[0-9a-f]{32}$`),
    );
  });

  let issueId = "";
  await test.step("the app sends a report", async () => {
    await katherine.say("a customer reports a problem from the app, with a screenshot");
    issueId = await sendReport(request, page, {
      projectKey,
      text: "Coupon code is ignored at checkout",
      site: "initech",
    });
  });

  let pageUrl = "";
  await test.step("it was filed in Notion, the screenshot uploaded", async () => {
    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await katherine.say("sees the report was sent to Notion");
    const delivered = page.getByRole("link", { name: "Sent to Notion" });
    await expect(async () => {
      await page.reload();
      await expect(delivered).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    pageUrl = (await delivered.getAttribute("href")) ?? "";
    expect(pageUrl).toMatch(new RegExp(`^${FAKE_NOTION_URL}/[0-9a-f]{32}$`));

    await page.goto(pageUrl);
    await katherine.say("opens the page: its properties are mapped, and the screenshot is Notion's own copy");
    await expect(page.getByRole("heading", { name: "Coupon code is ignored at checkout" })).toBeVisible();
    await expect(page.getByTestId("prop-Status")).toHaveText("Not started");
    await expect(page.getByTestId("prop-Type")).toHaveText("Bug");
    await expect(page.locator(".blocks img").first()).toHaveAttribute("data-source", "file_upload");
    await expect(page.getByRole("link", { name: "Open in Tellfix" })).toBeVisible();
  });

  await test.step("setting the page to Done in Notion resolves the report", async () => {
    await katherine.say("sets the page's status to Done in Notion");
    await page.getByRole("combobox", { name: "Set status" }).selectOption({ label: "Done" });
    await page.getByRole("button", { name: "Set status" }).click();
    await expect(page.getByTestId("prop-Status")).toHaveText("Done");

    await katherine.say("the report in Tellfix is resolved");
    await expect(async () => {
      await page.goto(`/projects/${projectId}/issues/${issueId}`);
      await expect(page.locator("ol", { hasText: "Reported" })).toContainText(
        "Tellfix changed status from New to Resolved",
        { timeout: 1000 },
      );
      // The fake tells the webhook 300 ms after the change, so a load can
      // read the report before it moves and its history after: wait for
      // the report itself to be Resolved, not only its history.
      await expect(page.getByRole("button", { name: "Reopen", exact: true })).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await test.step("reopening the report sets the page back", async () => {
    await katherine.say("reopens the report in Tellfix");
    await page.getByRole("button", { name: "Reopen", exact: true }).click();
    await expect(page.locator("ol", { hasText: "Reported" })).toContainText("changed status from Resolved to");

    await katherine.say("the page is Not started again");
    await expect(async () => {
      await page.goto(pageUrl);
      await expect(page.getByTestId("prop-Status")).toHaveText("Not started", { timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await test.step("removing the connection in Notion asks for a reconnect", async () => {
    await page.goto(`${FAKE_NOTION_URL}/connections`);
    await katherine.say("removes the Tellfix connection in Notion");
    await page.getByRole("button", { name: "Remove connection" }).click();
    await expect(page.getByText("Not connected.")).toBeVisible();

    await katherine.say("the next report can't be sent, and Settings asks to reconnect");
    await sendReport(request, page, { projectKey, text: "Totals are rounded wrong", site: "initech" });
    await expect(async () => {
      await page.goto(`/projects/${projectId}/settings?tab=destinations`);
      await card.getByRole("button", { name: "Configure" }).click();
      await expect(card.getByText("Needs reconnecting")).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 15_000 });

    await katherine.say("connects Notion again; the database and mapping stay picked");
    await card.getByRole("button", { name: "Reconnect Notion" }).click();
    await page.getByRole("link", { name: "Allow access" }).click();
    await expect(card.getByText("Notion connected. Pick a database below.")).toBeVisible();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
    await expect(card.getByRole("combobox", { name: "Database" })).toHaveText("Bug tracker");
    await expect(card.getByRole("combobox", { name: "Done means" })).toHaveText("Done");
  });

  await katherine.context.close();
});
