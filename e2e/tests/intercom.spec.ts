import { expect, test } from "@playwright/test";

import { FAKE_INTERCOM_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { sendReport } from "./report.ts";
import { seed } from "./seed.ts";

// Intercom end to end, against the local fake (backend/scripts/
// fake-intercom.ts): a Customer installs the app on Intercom's own screen
// and picks a team inbox. A report sent the way a host app sends it starts
// a conversation from a new lead for its sender, with the whole report as a note and the
// screenshot attached; closing the conversation in Intercom resolves the
// report (the app's webhook hears it), and reopening the report in Tellfix
// opens the conversation again. Uninstalling the app marks the connection,
// and installing it again brings it back.

const INBOX = `${FAKE_INTERCOM_URL}/a/inbox/acme1234/inbox/conversation/`;

test("a report becomes an Intercom conversation, and its status syncs both ways", async ({
  browser,
  request,
}, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-intercom.ts");
  const grace = await person(browser, testInfo, "Grace", email);
  const { page } = grace;
  const card = page.locator("div.rounded-xl", { hasText: "Intercom" }).last();

  await test.step("sign in", async () => {
    await grace.say("signs in with an emailed code");
    await signIn(grace);
  });

  await test.step("cancel on Intercom's screen", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await card.getByRole("button", { name: "Configure" }).click();
    await grace.say("starts installing Intercom, then cancels on Intercom's screen");
    await card.getByRole("button", { name: "Connect Intercom" }).click();
    await expect(page.getByRole("heading", { name: "Install Tellfix on Acme" })).toBeVisible();
    await page.getByRole("link", { name: "Cancel" }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/settings\\?tab=destinations$`));
    await expect(card.getByText("Intercom wasn't connected")).toBeVisible();
  });

  await test.step("install the app on the workspace", async () => {
    await grace.say("installs Tellfix on the Acme workspace");
    await card.getByRole("button", { name: "Connect Intercom" }).click();
    await page.getByRole("link", { name: "Authorize access" }).click();
    await expect(
      card.getByText("Intercom connected. Pick a team inbox below, or leave conversations unassigned."),
    ).toBeVisible();
  });

  await test.step("pick the team inbox and save", async () => {
    await grace.say("assigns new conversations to the Support team, and keeps status sync on");
    // the list opens in a portal, outside the card
    await card.getByRole("combobox", { name: "Assign new conversations to" }).click();
    await expect(page.getByRole("option", { name: "Billing" })).toBeVisible();
    await page.getByRole("option", { name: "Support" }).click();
    await card.getByRole("button", { name: "Send reports to Intercom" }).click();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
  });

  await test.step("send a test report", async () => {
    await grace.say("sends a test report to see where it lands");
    await card.getByRole("button", { name: "Send a test report" }).click();
    await expect(card.getByText("Test report created")).toBeVisible();
    await expect(card.getByRole("link", { name: "see the conversation in Intercom" })).toHaveAttribute(
      "href",
      new RegExp(`^${INBOX}\\d+$`),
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

  let conversationUrl = "";
  await test.step("it started a conversation from its sender, the report in a note", async () => {
    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await grace.say("sees the report was sent to Intercom");
    const delivered = page.getByRole("link", { name: "Sent to Intercom" });
    await expect(async () => {
      await page.reload();
      await expect(delivered).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    conversationUrl = (await delivered.getAttribute("href")) ?? "";
    expect(conversationUrl).toMatch(new RegExp(`^${INBOX}\\d+$`));

    await page.goto(conversationUrl);
    await grace.say("opens the conversation: Ana wrote in, and the report is a note with the screenshot");
    await expect(page.locator(".msg")).toContainText("Coupon code is ignored at checkout");
    // The project doesn't email its reporters, so the lead has no email for Intercom to write
    // to; the note still says who it was.
    await expect(page.getByTestId("contact")).toHaveText("Lead");
    await expect(page.locator(".note").getByText("ana@hooli.example").first()).toBeVisible();
    await expect(page.getByTestId("team")).toHaveText("Support");
    await expect(page.locator(".note img").first()).toBeVisible();
    await expect(page.getByText("TypeError: cart.total is undefined").first()).toBeVisible();
    await expect(page.getByTestId("state")).toHaveText("open");
  });

  await test.step("closing the conversation in Intercom resolves the report", async () => {
    await grace.say("closes the conversation in Intercom");
    await page.getByRole("button", { name: "Close" }).click();
    await expect(page.getByTestId("state")).toHaveText("closed");

    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await grace.say("the report in Tellfix is resolved");
    await expect(page.locator("ol", { hasText: "Reported" })).toContainText(
      "Tellfix changed status from New to Resolved",
    );
  });

  await test.step("reopening the report opens the conversation again", async () => {
    await grace.say("reopens the report in Tellfix");
    await page.getByRole("button", { name: "Reopen", exact: true }).click();
    await expect(page.locator("ol", { hasText: "Reported" })).toContainText("changed status from Resolved to");

    await grace.say("the conversation is open again");
    await expect(async () => {
      await page.goto(conversationUrl);
      await expect(page.getByTestId("state")).toHaveText("open", { timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await test.step("uninstalling the app in Intercom asks for a reconnect", async () => {
    await page.goto(`${FAKE_INTERCOM_URL}/apps`);
    await grace.say("uninstalls Tellfix from the workspace");
    await page.getByRole("button", { name: "Uninstall" }).click();
    await expect(page.getByText("Not installed.")).toBeVisible();

    await grace.say("the next report can't be sent, and Settings asks to reconnect");
    await sendReport(request, page, { projectKey, text: "Totals are rounded wrong", site: "hooli" });
    await expect(async () => {
      await page.goto(`/projects/${projectId}/settings?tab=destinations`);
      await card.getByRole("button", { name: "Configure" }).click();
      await expect(card.getByText("Needs reconnecting")).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 15_000 });

    await grace.say("installs Intercom again; the team stays picked");
    await card.getByRole("button", { name: "Reconnect Intercom" }).click();
    await page.getByRole("link", { name: "Authorize access" }).click();
    await expect(card.getByText("Intercom connected.")).toBeVisible();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
    await expect(card.getByRole("combobox", { name: "Assign new conversations to" })).toHaveText("Support");
  });

  await test.step("stopping sending", async () => {
    await grace.say("stops sending this project's reports to Intercom, and confirms");
    await card.getByRole("button", { name: "Stop sending" }).click();
    await card.getByRole("button", { name: "Stop sending" }).last().click();
    await expect(card.getByRole("button", { name: "Send reports to Intercom" })).toBeVisible();
  });

  await grace.context.close();
});
