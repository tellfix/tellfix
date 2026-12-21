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
