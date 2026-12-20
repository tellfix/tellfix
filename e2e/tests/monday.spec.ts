import { expect, test } from "@playwright/test";

import { FAKE_MONDAY_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { sendReport } from "./report.ts";
import { seed } from "./seed.ts";

// Monday.com end to end, against the local fake (backend/scripts/fake-monday.ts):
// a Customer approves the app on monday's screen (OAuth 2.1 with PKCE) and
// picks a board, its groups and its status column. Saving adds a webhook to
// the board, through monday's challenge to the backend. The fake's access
// tokens last 30 seconds and its refresh tokens work once, so every call the
// backend makes refreshes first and rotates the pair. A report sent the way
// a host app sends it lands as an item in the New group, the report as its
// update with the screenshot uploaded there; setting the item's status to
// Done in monday resolves the report (the event signed with a JWT), and
// reopening the report in Tellfix sets it back. Uninstalling the app marks
// the connection and takes its webhook, and connecting again brings both back.

test("a report becomes a monday.com item, and its status syncs both ways", async ({ browser, request }, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-monday.ts");
  const mary = await person(browser, testInfo, "Mary", email);
  const { page } = mary;
  const card = page.locator("div.rounded-xl", { hasText: "Monday.com" }).last();

  await test.step("sign in", async () => {
    await mary.say("signs in with an emailed code");
    await signIn(mary);
  });

  await test.step("decline on monday's screen", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await card.getByRole("button", { name: "Configure" }).click();
    await mary.say("starts connecting Monday.com, then declines on monday's screen");
    await card.getByRole("button", { name: "Connect Monday.com" }).click();
    await expect(
      page.getByRole("heading", { name: "Tellfix would like to access your monday.com account" }),
    ).toBeVisible();
    await expect(page.getByText("webhooks:write")).toBeVisible();
    await page.getByRole("link", { name: "Deny" }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/settings\\?tab=destinations$`));
    await expect(card.getByText("Monday.com wasn't connected")).toBeVisible();
  });

  await test.step("approve the app", async () => {
    await mary.say("connects Monday.com and allows it");
    await card.getByRole("button", { name: "Connect Monday.com" }).click();
    await page.getByRole("link", { name: "Allow" }).click();
    await expect(card.getByText("Monday.com connected. Pick a board below.")).toBeVisible();
  });

  await test.step("pick the board, groups and status, and save", async () => {
    await mary.say("picks the Bugs board; bugs go to New, feature requests to Ideas");
    // the list opens in a portal, outside the card
    await card.getByRole("combobox", { name: "Board" }).click();
    await expect(page.getByRole("option", { name: "Subitems of Bugs" })).toHaveCount(0);
    await page.getByRole("option", { name: "Bugs", exact: true }).click();
    await card.getByRole("combobox", { name: "Bugs go to" }).click();
    await page.getByRole("option", { name: "New" }).click();
    // A group for feature requests is suggested by its name, and the status
    // column's labels: the one monday marks done, and another for new items.
    await expect(card.getByRole("combobox", { name: "Feature requests go to" })).toHaveText("Ideas");
    await expect(card.getByRole("combobox", { name: "Status column" })).toHaveText("Status");
    await expect(card.getByRole("combobox", { name: "Done means" })).toHaveText("Done");
    await expect(card.getByRole("combobox", { name: "New items start as" })).toHaveText("Working on it");
    await expect(card.getByRole("checkbox")).toBeChecked();
    await card.getByRole("button", { name: "Send reports to Monday.com" }).click();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();

    await page.goto(`${FAKE_MONDAY_URL}/apps`);
    await mary.say("monday has the webhook Tellfix added to the board");
    await expect(page.getByText("Webhooks: 1")).toBeVisible();
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await card.getByRole("button", { name: "Configure" }).click();
  });

  await test.step("send a test report", async () => {
    await mary.say("sends a test report to see where it lands");
    await card.getByRole("button", { name: "Send a test report" }).click();
    await expect(card.getByText("Test report created")).toBeVisible();
    await expect(card.getByRole("link", { name: "see the item in Monday.com" })).toHaveAttribute(
      "href",
      new RegExp(`^${FAKE_MONDAY_URL}/boards/\\d+/pulses/\\d+$`),
    );
  });

  let issueId = "";
  await test.step("the app sends a report", async () => {
    await mary.say("a customer reports a problem from the app, with a screenshot");
    issueId = await sendReport(request, page, {
      projectKey,
      text: "Discount isn't applied to the invoice",
      site: "initech",
    });
  });

  let itemUrl = "";
  await test.step("it was filed in monday, the screenshot on its update", async () => {
    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await mary.say("sees the report was sent to Monday.com");
    const delivered = page.getByRole("link", { name: "Sent to Monday.com" });
    await expect(async () => {
      await page.reload();
      await expect(delivered).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    itemUrl = (await delivered.getAttribute("href")) ?? "";
    expect(itemUrl).toMatch(new RegExp(`^${FAKE_MONDAY_URL}/boards/\\d+/pulses/\\d+$`));

    await page.goto(itemUrl);
    await mary.say("opens the item: it is in New, Working on it, with the report and its screenshot as an update");
    await expect(page.getByRole("heading", { name: "Discount isn't applied to the invoice" })).toBeVisible();
    await expect(page.getByTestId("group")).toHaveText("New");
    await expect(page.getByTestId("value-status")).toHaveText("Working on it");
    const update = page.getByTestId("update").first();
    await expect(update.getByRole("link", { name: "Open in Tellfix" })).toBeVisible();
    await expect(update.locator("img")).toHaveAttribute("src", new RegExp(`^${FAKE_MONDAY_URL}/files/`));
  });

  await test.step("setting the item to Done in monday resolves the report", async () => {
    await mary.say("sets the item's status to Done in monday");
    await page.getByTestId("status-status").selectOption({ label: "Done" });
    await page.getByRole("button", { name: "Set Status" }).click();
    await expect(page.getByTestId("value-status")).toHaveText("Done");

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

  await test.step("reopening the report sets the item back", async () => {
    await mary.say("reopens the report in Tellfix");
    await page.getByRole("button", { name: "Reopen", exact: true }).click();
    await expect(page.locator("ol", { hasText: "Reported" })).toContainText("changed status from Resolved to");
    await expect(page.getByRole("button", { name: "Reopen", exact: true })).toHaveCount(0);

    await mary.say("the item is Working on it again");
    await expect(async () => {
      await page.goto(itemUrl);
      await expect(page.getByTestId("value-status")).toHaveText("Working on it", { timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await test.step("revoking the app asks for a reconnect", async () => {
    await page.goto(`${FAKE_MONDAY_URL}/apps`);
    await mary.say("uninstalls Tellfix from monday, which takes its webhook");
    await page.getByRole("button", { name: "Revoke access" }).click();
    await expect(page.getByText("Not installed.")).toBeVisible();
    await expect(page.getByText("Webhooks: 0")).toBeVisible();

    await mary.say("the next report can't be sent, and Settings asks to reconnect");
    await sendReport(request, page, { projectKey, text: "Totals are rounded wrong", site: "initech" });
    await expect(async () => {
      await page.goto(`/projects/${projectId}/settings?tab=destinations`);
      await card.getByRole("button", { name: "Configure" }).click();
      await expect(card.getByText("Needs reconnecting")).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 15_000 });

    await mary.say("connects Monday.com again; the board and groups stay picked");
    await card.getByRole("button", { name: "Reconnect Monday.com" }).click();
    await page.getByRole("link", { name: "Allow" }).click();
    await expect(card.getByText("Monday.com connected. Pick a board below.")).toBeVisible();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
    await expect(card.getByRole("combobox", { name: "Board" })).toHaveText("Bugs");
    await expect(card.getByRole("combobox", { name: "Bugs go to" })).toHaveText("New");

    await mary.say("monday has the board's webhook again");
    await expect(async () => {
      await page.goto(`${FAKE_MONDAY_URL}/apps`);
      await expect(page.getByText("Webhooks: 1")).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await mary.context.close();
});
