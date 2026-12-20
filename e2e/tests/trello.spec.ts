import { expect, test } from "@playwright/test";

import { FAKE_TRELLO_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { sendReport } from "./report.ts";
import { seed } from "./seed.ts";

// Trello end to end, against the local fake (backend/scripts/fake-trello.ts):
// a Customer approves the app on Atlassian's consent screen (OAuth 2.0 with
// PKCE) and picks a board, a list and the done list. The fake's access
// tokens last 30 seconds, so every call the backend makes refreshes first,
// and each refresh token works once. A report sent the way a host app sends
// it lands as a card with its screenshot as the cover; moving the card to
// the done list in Trello resolves the report, and reopening the report in
// Tellfix moves the card back. Revoking the app marks the connection, and
// connecting again brings it back. Stopping sending asks first.

test("a report becomes a Trello card, and its status syncs both ways", async ({ browser, request }, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-trello.ts");
  const katherine = await person(browser, testInfo, "Katherine", email);
  const { page } = katherine;
  const card = page.locator("div.rounded-xl", { hasText: "Trello" }).last();

  await test.step("sign in", async () => {
    await katherine.say("signs in with an emailed code");
    await signIn(katherine);
  });

  await test.step("cancel on Atlassian's screen", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await card.getByRole("button", { name: "Configure" }).click();
    await katherine.say("starts connecting Trello, then cancels on Atlassian's screen");
    await card.getByRole("button", { name: "Connect Trello" }).click();
    await expect(
      page.getByRole("heading", { name: "Tellfix is requesting access to your Atlassian account" }),
    ).toBeVisible();
    await page.getByRole("link", { name: "Cancel" }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/settings\\?tab=destinations$`));
    await expect(card.getByText("Trello wasn't connected")).toBeVisible();
  });

  await test.step("approve the app", async () => {
    await katherine.say("connects Trello and accepts");
    await card.getByRole("button", { name: "Connect Trello" }).click();
    await page.getByRole("link", { name: "Accept" }).click();
    await expect(card.getByText("Trello connected. Pick a board and list below.")).toBeVisible();
  });

  await test.step("pick the board, lists and a label, and save", async () => {
    await katherine.say("picks the Inbox list on the Product board; resolved reports move to Done");
    // One board: already chosen.
    await expect(card.getByRole("combobox", { name: "Board", exact: true })).toHaveText("Product");
    // the list opens in a portal, outside the card
    await card.getByRole("combobox", { name: "New cards go to" }).click();
    await page.getByRole("option", { name: "Inbox" }).click();
    // A list called Done is suggested.
    await expect(card.getByRole("combobox", { name: "Resolved reports move to" })).toHaveText("Done");
    await card.getByRole("button", { name: "bug", exact: true }).click();
    await expect(card.getByRole("checkbox")).toBeChecked();
    await card.getByRole("button", { name: "Send reports to Trello" }).click();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
  });

  await test.step("send a test report", async () => {
    await katherine.say("sends a test report to see where it lands");
    await card.getByRole("button", { name: "Send a test report" }).click();
    await expect(card.getByText("Test report created")).toBeVisible();
    await expect(card.getByRole("link", { name: "see the card in Trello" })).toHaveAttribute(
      "href",
      new RegExp(`^${FAKE_TRELLO_URL}/c/\\w+$`),
    );
  });

  let issueId = "";
  await test.step("the app sends a report", async () => {
    await katherine.say("a customer reports a problem from the app, with a screenshot");
    issueId = await sendReport(request, page, {
      projectKey,
      text: "Gift card balance is not applied",
      site: "piedpiper",
    });
  });

  let cardUrl = "";
  await test.step("it was filed in Trello, screenshot as the cover", async () => {
    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await katherine.say("sees the report was sent to Trello");
    const delivered = page.getByRole("link", { name: "Sent to Trello" });
    await expect(async () => {
      await page.reload();
      await expect(delivered).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    cardUrl = (await delivered.getAttribute("href")) ?? "";
    expect(cardUrl).toMatch(new RegExp(`^${FAKE_TRELLO_URL}/c/\\w+$`));

    await page.goto(cardUrl);
    await katherine.say("opens the card: the screenshot is its cover, and linked in the description");
    await expect(page.getByRole("heading", { name: "Gift card balance is not applied" })).toBeVisible();
    await expect(page.getByText("Attachments (1)")).toBeVisible();
    await expect(page.getByRole("img", { name: "Cover" })).toHaveAttribute(
      "src",
      new RegExp(`^${FAKE_TRELLO_URL}/files/`),
    );
    await expect(page.locator(".rich img").first()).toHaveAttribute("src", new RegExp(`^${FAKE_TRELLO_URL}/files/`));
    await expect(page.getByText("bug", { exact: true })).toBeVisible();
    await expect(page.getByTestId("list")).toHaveText("Inbox");
  });

  await test.step("moving the card to Done in Trello resolves the report", async () => {
    await katherine.say("moves the card to Done in Trello");
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByTestId("list")).toHaveText("Done");

    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await katherine.say("the report in Tellfix is resolved");
    await expect(page.locator("ol", { hasText: "Reported" })).toContainText(
      "Tellfix changed status from New to Resolved",
    );
  });

  await test.step("reopening the report moves the card back", async () => {
    await katherine.say("reopens the report in Tellfix");
    await page.getByRole("button", { name: "Reopen", exact: true }).click();
    await expect(page.locator("ol", { hasText: "Reported" })).toContainText("changed status from Resolved to");

    await katherine.say("the card is back in Inbox");
    await expect(async () => {
      await page.goto(cardUrl);
      await expect(page.getByTestId("list")).toHaveText("Inbox", { timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await test.step("archiving the card resolves the report again", async () => {
    await katherine.say("archives the card in Trello");
    await page.getByRole("button", { name: "Archive" }).click();
    await expect(page.getByTestId("archived")).toHaveText("yes");
    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await expect(page.locator("ol", { hasText: "Reported" })).toContainText(
      "Tellfix changed status from Open to Resolved",
    );
  });

  await test.step("revoking the app asks for a reconnect", async () => {
    await page.goto(`${FAKE_TRELLO_URL}/apps`);
    await katherine.say("revokes Tellfix's access to Trello");
    await page.getByRole("button", { name: "Revoke access" }).click();
    await expect(page.getByText("Not connected.")).toBeVisible();

    await katherine.say("the next report can't be sent, and Settings asks to reconnect");
    await sendReport(request, page, { projectKey, text: "Totals are rounded wrong", site: "piedpiper" });
    await expect(async () => {
      await page.goto(`/projects/${projectId}/settings?tab=destinations`);
      await card.getByRole("button", { name: "Configure" }).click();
      await expect(card.getByText("Needs reconnecting")).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 15_000 });

    await katherine.say("connects Trello again; the board and lists stay picked");
    await card.getByRole("button", { name: "Reconnect Trello" }).click();
    await page.getByRole("link", { name: "Accept" }).click();
    await expect(card.getByText("Trello connected. Pick a board and list below.")).toBeVisible();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
    await expect(card.getByRole("combobox", { name: "New cards go to" })).toHaveText("Inbox");
    await expect(card.getByRole("combobox", { name: "Resolved reports move to" })).toHaveText("Done");
  });

  await test.step("stopping sending asks first, then stops", async () => {
    await katherine.say("stops sending this project's reports to Trello, and confirms");
    await card.getByRole("button", { name: "Stop sending" }).click();
    // The card asks before it stops: the second "Stop sending" is the confirmation.
    await card.getByRole("button", { name: "Stop sending" }).last().click();
    await expect(card.getByRole("button", { name: "Send reports to Trello" })).toBeVisible();
  });

  await katherine.context.close();
});
