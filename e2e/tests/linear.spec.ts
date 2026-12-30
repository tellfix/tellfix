import { expect, test } from "@playwright/test";

import { FAKE_LINEAR_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { sendReport } from "./report.ts";
import { seed } from "./seed.ts";

test("a report becomes a Linear issue and its status syncs both ways", async ({ browser, request }, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-linear.ts");
  const grace = await person(browser, testInfo, "Grace", email);
  const { page } = grace;
  await signIn(grace);

  await grace.say("connects Linear and chooses the Web team");
  await page.goto(`/projects/${projectId}/settings?tab=destinations`);
  await page.getByRole("button", { name: "Linear", exact: true }).click();
  const card = page.getByRole("group", { name: "Linear", exact: true });
  await card.getByRole("button", { name: "Connect Linear" }).click();
  await page.getByRole("link", { name: "Authorize" }).click();
  await expect(card.getByText("Linear connected. Pick a team below.")).toBeVisible();
  await card.getByRole("combobox", { name: "Team", exact: true }).click();
  await page.getByRole("option", { name: "Web", exact: true }).click();
  await card.getByRole("button", { name: "File reports in Web" }).click();
  await expect(card.getByText("Sending", { exact: true })).toBeVisible();

  const text = "Cart does not show discounts";
  const issueId = await sendReport(request, page, { projectKey, text, site: "hooli" });
  await grace.say("completes the new issue in Linear");
  const issue = page.getByRole("row", { name: /WEB-1/ });
  await expect(async () => {
    await page.goto(`${FAKE_LINEAR_URL}/issues`);
    await expect(issue).toContainText(text, { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await issue.getByRole("combobox").selectOption({ label: "Done" });
  await issue.getByRole("button", { name: "Move" }).click();
  await expect(page.getByText("Tellfix answered 200.", { exact: false })).toBeVisible();

  await grace.say("reopens the resolved report in Tellfix");
  await page.goto(`/projects/${projectId}/issues/${issueId}`);
  await expect(page.getByRole("link", { name: "Linear issue" })).toHaveAttribute(
    "href",
    `${FAKE_LINEAR_URL}/issues#WEB-1`,
  );
  await page.getByRole("button", { name: "Reopen", exact: true }).click();
  await expect(page.getByRole("button", { name: "Open", exact: true })).toBeVisible();
  await expect(async () => {
    await page.goto(`${FAKE_LINEAR_URL}/issues`);
    await expect(issue.getByRole("combobox")).toHaveValue("st-todo", { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await grace.context.close();
});

test("public replies and Linear comments sync both ways, and internal ones stay put", async ({
  browser,
  request,
}, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-linear-comments.ts");
  const ada = await person(browser, testInfo, "Ada", email);
  const { page } = ada;
  await signIn(ada);

  await ada.say("connects Linear, chooses the Web team and turns on comment sync");
  await page.goto(`/projects/${projectId}/settings?tab=destinations`);
  await page.getByRole("button", { name: "Linear", exact: true }).click();
  const card = page.getByRole("group", { name: "Linear", exact: true });
  await card.getByRole("button", { name: "Connect Linear" }).click();
  await page.getByRole("link", { name: "Authorize" }).click();
  await expect(card.getByText("Linear connected. Pick a team below.")).toBeVisible();
  await card.getByRole("combobox", { name: "Team", exact: true }).click();
  await page.getByRole("option", { name: "Web", exact: true }).click();
  await card.getByRole("checkbox", { name: "Sync comments both ways" }).check();
  await card.getByRole("button", { name: "File reports in Web" }).click();
  await expect(card.getByText("Sending", { exact: true })).toBeVisible();

  const text = "Coupon field rejects valid codes";
  const issueId = await sendReport(request, page, { projectKey, text, site: "initech" });
  const row = page.getByRole("row", { name: new RegExp(text) });
  await expect(async () => {
    await page.goto(`${FAKE_LINEAR_URL}/issues`);
    await expect(row).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });

  await ada.say("leaves an internal note and a public reply on the report");
  await page.goto(`/projects/${projectId}/issues/${issueId}`);
  await expect(page.getByText("Comments synced")).toBeVisible();
  await page.getByRole("textbox", { name: "New comment" }).fill("Internal: the coupon service belongs to payments");
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await expect(page.getByText("Internal: the coupon service belongs to payments")).toBeVisible();
  await page.getByRole("radio", { name: "Public reply" }).click();
  const reply = page.getByRole("textbox", { name: "Public reply" });
  await reply.fill("Thanks @alex, fixed in the next release");
  await expect(page.getByText(/Also posts to Linear/)).toBeVisible();
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByText("Thanks @alex, fixed in the next release")).toBeVisible();

  await ada.say("sees only the public reply in Linear, with the mention defused");
  const thread = row.getByRole("list", { name: /Comments on/ });
  await expect(async () => {
    await page.goto(`${FAKE_LINEAR_URL}/issues`);
    await expect(thread).toContainText("(via Tellfix)", { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await expect(thread).toContainText("Thanks @\u200Balex, fixed in the next release");
  await expect(thread).not.toContainText("Internal:");
  await expect(thread).not.toContainText(email);

  await ada.say("comments in Linear, and the comment shows on the report");
  await row.getByRole("textbox", { name: /Comment on/ }).fill("Confirmed on staging");
  await row.getByRole("button", { name: "Comment" }).click();
  await expect(page.getByText("Tellfix answered 200.", { exact: false })).toBeVisible();
  await page.goto(`/projects/${projectId}/issues/${issueId}`);
  await expect(page.getByText("Confirmed on staging")).toBeVisible();
  await expect(page.getByTitle("Synced from Linear")).toHaveCount(1);
  // Our own reply came back from Linear as a webhook too: it is not a second comment.
  await expect(page.getByText("Thanks @alex, fixed in the next release")).toHaveCount(1);
  await expect(page.getByText("(via Tellfix)")).toHaveCount(0);

  await ada.say("replies while Linear refuses comments, and is told it didn't get there");
  await page.goto(`${FAKE_LINEAR_URL}/issues`);
  await page.getByRole("button", { name: "Refuse comments" }).click();
  await page.goto(`/projects/${projectId}/issues/${issueId}`);
  await expect(page.getByText("Comments synced")).toBeVisible();
  await page.getByRole("radio", { name: "Public reply" }).click();
  await reply.fill("It ships on Friday");
  // The public threads above have a Send reply of their own.
  await page.getByRole("button", { name: "Send reply" }).last().click();
  await expect(page.getByText(/Failed to sync to Linear: Missing comments:create scope/)).toBeVisible();
  await expect(page.getByText("Comment sync failed")).toBeVisible();
  await expect(page.getByText("Comments synced")).toHaveCount(0);

  await ada.say("retries once Linear takes comments, and it gets there once");
  const linear = await ada.context.newPage();
  await linear.goto(`${FAKE_LINEAR_URL}/issues`);
  await linear.getByRole("button", { name: "Allow comments" }).click();
  await page.getByRole("button", { name: "Retry syncing comment to Linear" }).click();
  await expect(page.getByText("Comments synced")).toBeVisible();
  await expect(page.getByText(/Failed to sync to Linear/)).toHaveCount(0);
  await linear.goto(`${FAKE_LINEAR_URL}/issues`);
  await expect(linear.getByRole("row", { name: new RegExp(text) }).getByText("It ships on Friday")).toHaveCount(1);

  // A refused comment stops no reports: the connection is still in use.
  await page.goto(`/projects/${projectId}/settings?tab=destinations`);
  await expect(card.getByText("Sending", { exact: true })).toBeVisible();
  await ada.context.close();
});
