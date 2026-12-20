import { expect, test } from "@playwright/test";

import { FAKE_JIRA_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { sendReport } from "./report.ts";
import { seed } from "./seed.ts";

// Jira end to end, against the local fake (backend/scripts/fake-jira.ts): a
// Customer approves Tellfix on Atlassian's screen, picks a project and how
// each kind of report is filed, and a report sent the way a host app sends
// it becomes a Jira issue with its screenshot attached. Moving the issue to
// done in Jira resolves the report; reopening the report moves it back.

test("a report from the app is filed in Jira, and its status follows the issue both ways", async ({
  browser,
  request,
}, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-jira.ts");
  const ada = await person(browser, testInfo, "Ada", email);
  const { page } = ada;
  const card = page.locator("div.rounded-xl", { hasText: "Jira" }).last();

  await test.step("sign in", async () => {
    await ada.say("signs in with an emailed code");
    await signIn(ada);
  });

  await test.step("decline on Atlassian's screen", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await page.getByRole("button", { name: "Jira", exact: true }).click();
    await ada.say("starts connecting Jira, then cancels on Atlassian's screen");
    await card.getByRole("button", { name: "Connect Jira" }).click();
    await expect(page.getByRole("heading", { name: /Tellfix is requesting access/ })).toBeVisible();
    for (const scope of ["read:jira-work", "write:jira-work", "manage:jira-webhook", "offline_access"]) {
      await expect(page.getByText(scope, { exact: true })).toBeVisible();
    }
    await page.getByRole("link", { name: "Cancel" }).click();
    await expect(card.getByText("Jira wasn't connected")).toBeVisible();
  });

  await test.step("approve the app", async () => {
    await ada.say("connects Jira and accepts: the grant reaches the Acme and Beta sites");
    await card.getByRole("button", { name: "Connect Jira" }).click();
    await page.getByRole("link", { name: "Accept" }).click();
    await expect(card.getByText("Jira connected. Pick a project below.")).toBeVisible();
    await ada.say("one connection per site: she picks Acme");
    await card.getByRole("combobox", { name: "Jira site" }).click();
    await expect(page.getByRole("option", { name: "Beta" })).toBeVisible();
    await page.getByRole("option", { name: "Acme" }).click();
  });

  await test.step("pick the project and how reports are filed", async () => {
    await ada.say("picks the Web project: bugs as Bug, feature requests as Story");
    await card.getByRole("combobox", { name: "Jira project" }).click();
    await page.getByRole("option", { name: "Web (WEB)" }).click();
    await expect(card.getByRole("combobox", { name: "Bugs: issue type" })).toHaveText("Bug");
    await expect(card.getByRole("combobox", { name: "Feature requests: issue type" })).toHaveText("Story");
    await ada.say("Bug needs a Product in this project: picks Store");
    await card.getByRole("combobox", { name: "Product" }).click();
    await page.getByRole("option", { name: "Store" }).click();
    await card.getByRole("button", { name: "Send reports to WEB" }).click();
    await expect(card.getByRole("button", { name: "Save" })).toBeVisible();
  });

  await test.step("send a test report", async () => {
    await ada.say("sends a test report to see where it lands");
    await card.getByRole("button", { name: "Send a test report" }).click();
    await expect(card.getByText("Test report created")).toBeVisible();
    await expect(card.getByRole("link", { name: /WEB-1/ })).toHaveAttribute("href", `${FAKE_JIRA_URL}/browse/WEB-1`);
  });

  let issueId = "";
  await test.step("the app sends a report", async () => {
    await ada.say("a customer reports a problem from the app, with a screenshot");
    issueId = await sendReport(request, page, {
      projectKey,
      text: "Checkout button does nothing *really*",
      site: "northwind",
    });
  });

  let jiraUrl = "";
  await test.step("it was filed as a Jira issue", async () => {
    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    const delivered = page.getByRole("link", { name: "Jira WEB-2" });
    await expect(async () => {
      await page.reload();
      await expect(delivered).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    jiraUrl = (await delivered.getAttribute("href")) ?? "";
    expect(jiraUrl).toBe(`${FAKE_JIRA_URL}/browse/WEB-2`);

    await page.goto(jiraUrl);
    await ada.say("opens the issue in Jira: the words, the details, the screenshot attached, a link back");
    await expect(page.getByRole("heading", { name: "Checkout button does nothing *really*" })).toBeVisible();
    for (const text of ["Ana Lima <ana@northwind.example>", "TypeError: cart.total is undefined", "Plan: "]) {
      await expect(page.getByText(text, { exact: false }).first()).toBeVisible();
    }
    await expect(page.locator("ul.attachments")).toContainText("screenshot.png");
    await expect(page.locator("ul.links").getByRole("link", { name: "Tellfix report" })).toHaveAttribute(
      "href",
      new RegExp(issueId),
    );
  });

  await test.step("done in Jira resolves the report", async () => {
    await ada.say("moves the issue to Done in Jira");
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.locator("b.status")).toHaveText("Done");
    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await ada.say("back in Tellfix, the report is resolved");
    await expect(async () => {
      await page.reload();
      await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: "Resolved", exact: true })).toBeVisible();
  });

  await test.step("reopening the report moves the issue back", async () => {
    await ada.say("reopens the report in Tellfix");
    await page.getByRole("button", { name: "Reopen" }).click();
    await expect(page.getByRole("button", { name: "Open", exact: true })).toBeVisible();
    await ada.say("the Jira issue is back in To Do");
    await expect(async () => {
      await page.goto(jiraUrl);
      await expect(page.locator("b.status")).toHaveText("To Do", { timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await ada.context.close();
});
