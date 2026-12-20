import { expect, test } from "@playwright/test";

import { FAKE_ZENDESK_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { sendReport } from "./report.ts";
import { seed } from "./seed.ts";

// Zendesk end to end, against the local fake (backend/scripts/
// fake-zendesk.ts): a Customer types their account's address, allows the
// client on Zendesk's own screen and picks a group and a tag, which adds a
// webhook and a trigger. A report sent the way a host app sends it lands as
// a ticket, with its screenshot attached; solving the ticket
// in Zendesk resolves the report, and reopening the report in Tellfix opens
// the ticket again. Revoking the client in Zendesk marks the connection, and
// connecting again brings it back. Stopping sending removes the webhook and
// the trigger.

test("a report becomes a Zendesk ticket, and its status syncs both ways", async ({ browser, request }, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-zendesk.ts");
  const grace = await person(browser, testInfo, "Grace", email);
  const { page } = grace;
  const card = page.locator("div.rounded-xl", { hasText: "Zendesk" }).last();

  await test.step("sign in", async () => {
    await grace.say("signs in with an emailed code");
    await signIn(grace);
  });

  await test.step("deny on Zendesk's screen", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await card.getByRole("button", { name: "Configure" }).click();
    await grace.say("types the account's address and starts connecting, then denies on Zendesk's screen");
    await card.getByRole("textbox", { name: "Zendesk address" }).fill("https://acme.zendesk.com/agent");
    await card.getByRole("button", { name: "Connect Zendesk" }).click();
    await expect(
      page.getByRole("heading", { name: "Tellfix is requesting access to your Zendesk account" }),
    ).toBeVisible();
    await page.getByRole("link", { name: "Deny" }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/settings\\?tab=destinations$`));
    await expect(card.getByText("Zendesk wasn't connected")).toBeVisible();
  });

  await test.step("allow the client for the account", async () => {
    await grace.say("connects acme.zendesk.com and allows Tellfix");
    await card.getByRole("textbox", { name: "Zendesk address" }).fill("acme");
    await card.getByRole("button", { name: "Connect Zendesk" }).click();
    await page.getByRole("link", { name: "Allow" }).click();
    await expect(card.getByText("Zendesk connected. Pick where tickets go below.")).toBeVisible();
  });

  await test.step("pick the group and a tag, and save", async () => {
    await grace.say("assigns new tickets to the Support group, tags them web, and keeps status sync on");
    // the list opens in a portal, outside the card
    await card.getByRole("combobox", { name: "Assign new tickets to" }).click();
    await expect(page.getByRole("option", { name: "Billing" })).toBeVisible();
    await page.getByRole("option", { name: "Support" }).click();
    await card.getByRole("textbox", { name: "Tags on every ticket" }).fill("web");
    await card.getByRole("button", { name: "Send reports to Zendesk" }).click();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
    await page.goto(`${FAKE_ZENDESK_URL}/admin/oauth`);
    await expect(page.locator("#hooks")).toHaveText("1 webhook. 1 trigger.");
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await card.getByRole("button", { name: "Configure" }).click();
  });

  await test.step("send a test report", async () => {
    await grace.say("sends a test report to see where it lands");
    await card.getByRole("button", { name: "Send a test report" }).click();
    await expect(card.getByText("Test report created")).toBeVisible();
    await expect(card.getByRole("link", { name: "see the ticket in Zendesk" })).toHaveAttribute(
      "href",
      new RegExp(`^${FAKE_ZENDESK_URL}/agent/tickets/\\d+$`),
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

  let ticketUrl = "";
  await test.step("it was filed in Zendesk, screenshot attached", async () => {
    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await grace.say("sees the report was sent to Zendesk");
    const delivered = page.getByRole("link", { name: /^Zendesk #\d+$/ });
    await expect(async () => {
      await page.reload();
      await expect(delivered).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    ticketUrl = (await delivered.getAttribute("href")) ?? "";
    expect(ticketUrl).toMatch(new RegExp(`^${FAKE_ZENDESK_URL}/agent/tickets/\\d+$`));

    await page.goto(ticketUrl);
    await grace.say(
      "opens the ticket: the report is an internal note with the screenshot attached, Grace the requester",
    );
    await expect(page.getByRole("heading", { name: "Coupon code is ignored at checkout" })).toBeVisible();
    await expect(page.getByTestId("requester")).toHaveText("grace@acme.example");
    await expect(page.getByText("tellfix, web")).toBeVisible();
    await expect(page.getByText("Attachments (1)")).toBeVisible();
    await expect(page.locator(".rich img").first()).toHaveAttribute(
      "src",
      new RegExp(`^${FAKE_ZENDESK_URL}/attachments/`),
    );
    await expect(page.getByText("TypeError: cart.total is undefined").first()).toBeVisible();
    await expect(page.getByTestId("status")).toHaveText("new");
  });

  await test.step("solving the ticket in Zendesk resolves the report", async () => {
    await grace.say("submits the ticket as solved in Zendesk");
    await page.getByRole("button", { name: "solved" }).click();
    await expect(page.getByTestId("status")).toHaveText("solved");

    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await grace.say("the report in Tellfix is resolved");
    await expect(page.locator("ol", { hasText: "Reported" })).toContainText(
      "Tellfix changed status from New to Resolved",
    );
  });

  await test.step("reopening the report opens the ticket again", async () => {
    await grace.say("reopens the report in Tellfix");
    await page.getByRole("button", { name: "Reopen", exact: true }).click();
    await expect(page.locator("ol", { hasText: "Reported" })).toContainText("changed status from Resolved to");

    await grace.say("the ticket is open again");
    await expect(async () => {
      await page.goto(ticketUrl);
      await expect(page.getByTestId("status")).toHaveText("open", { timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await test.step("revoking the client in Zendesk asks for a reconnect", async () => {
    await page.goto(`${FAKE_ZENDESK_URL}/admin/oauth`);
    await grace.say("revokes Tellfix's access in Zendesk");
    await page.getByRole("button", { name: "Revoke access" }).click();
    await expect(page.getByText("Not connected.")).toBeVisible();

    await grace.say("the next report can't be sent, and Settings asks to reconnect");
    await sendReport(request, page, { projectKey, text: "Totals are rounded wrong", site: "hooli" });
    await expect(async () => {
      await page.goto(`/projects/${projectId}/settings?tab=destinations`);
      await card.getByRole("button", { name: "Configure" }).click();
      await expect(card.getByText("Needs reconnecting")).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 15_000 });

    await grace.say("connects Zendesk again; the group stays picked");
    await card.getByRole("button", { name: "Reconnect Zendesk" }).click();
    await page.getByRole("link", { name: "Allow" }).click();
    await expect(card.getByText("Zendesk connected. Pick where tickets go below.")).toBeVisible();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
    await expect(card.getByRole("combobox", { name: "Assign new tickets to" })).toHaveText("Support");
  });

  await test.step("stopping sending removes the webhook and the trigger", async () => {
    await grace.say("stops sending this project's reports to Zendesk, and confirms");
    await card.getByRole("button", { name: "Stop sending" }).click();
    // The card asks before it stops: the second "Stop sending" is the confirmation.
    await card.getByRole("button", { name: "Stop sending" }).last().click();
    await expect(card.getByRole("button", { name: "Send reports to Zendesk" })).toBeVisible();
    await page.goto(`${FAKE_ZENDESK_URL}/admin/oauth`);
    await expect(page.locator("#hooks")).toHaveText("0 webhooks. 0 triggers.");
  });

  await grace.context.close();
});
