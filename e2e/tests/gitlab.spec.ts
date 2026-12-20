import { expect, test } from "@playwright/test";

import { FAKE_GITLAB_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { sendReport } from "./report.ts";
import { seed } from "./seed.ts";

// GitLab end to end, against the local fake (backend/scripts/fake-gitlab.ts):
// a Customer signs in to GitLab on its own screen, picks a project, and a
// report sent the way a host app sends it is filed there, its screenshot
// uploaded to the project. Closing the issue in GitLab resolves the report;
// reopening the report reopens the issue. Stopping removes the project hook.

test("a report from the app is filed as a GitLab issue, and its status follows both ways", async ({
  browser,
  request,
}, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-gitlab.ts");
  const ada = await person(browser, testInfo, "Ada", email);
  const { page } = ada;
  const card = page.locator("div.rounded-xl", { hasText: "GitLab" }).last();

  await test.step("sign in", async () => {
    await ada.say("signs in with an emailed code");
    await signIn(ada);
  });

  await test.step("deny, then connect GitLab on its own screen", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await card.getByRole("button", { name: "Configure" }).click();
    await ada.say("starts connecting GitLab, then denies it on GitLab's screen");
    await card.getByRole("button", { name: /^Connect localhost/ }).click();
    await expect(page.getByRole("heading", { name: "Authorize Tellfix to use your account?" })).toBeVisible();
    await expect(page.getByText("Scopes: api")).toBeVisible();
    await page.getByRole("link", { name: "Deny" }).click();
    await expect(card.getByText("GitLab wasn't connected")).toBeVisible();

    await ada.say("connects again and authorizes Tellfix");
    await card.getByRole("button", { name: /^Connect localhost/ }).click();
    await page.getByRole("link", { name: "Authorize" }).click();
    await expect(card.getByText("GitLab connected. Pick a project below.")).toBeVisible();
    await expect(card.getByText(/@ana on localhost/)).toBeVisible();
  });

  await test.step("pick the project and save", async () => {
    await ada.say("picks acme/web, which she maintains, and keeps sync on");
    await card.getByRole("combobox", { name: "Project" }).click();
    await expect(page.getByRole("option", { name: "acme/docs (no sync: not a Maintainer)" })).toBeVisible();
    await page.getByRole("option", { name: "acme/web", exact: true }).click();
    await card.getByRole("button", { name: "File reports in acme/web" }).click();
    await expect(card.getByRole("button", { name: "Send a test report" })).toBeVisible();

    await page.goto(`${FAKE_GITLAB_URL}/issues`);
    await expect(page.locator("#hooks")).toContainText("/webhooks/gitlab/");
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await card.getByRole("button", { name: "Configure" }).click();
  });

  await test.step("send a test report", async () => {
    await ada.say("sends a test report to see where it lands");
    await card.getByRole("button", { name: "Send a test report" }).click();
    await expect(card.getByRole("link", { name: "see it in GitLab" })).toHaveAttribute(
      "href",
      `${FAKE_GITLAB_URL}/acme/web/-/issues/1`,
    );
  });

  let issueId = "";
  await test.step("the app sends a report", async () => {
    await ada.say("a customer reports a problem from the app, with a screenshot");
    issueId = await sendReport(request, page, {
      projectKey,
      text: "Coupon code is ignored at checkout",
      site: "fabrikam",
    });
  });

  await test.step("it was filed in GitLab, screenshot and all", async () => {
    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    const delivered = page.getByRole("link", { name: "GitLab #2" });
    await expect(async () => {
      await page.reload();
      await expect(delivered).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await expect(delivered).toHaveAttribute("href", `${FAKE_GITLAB_URL}/acme/web/-/issues/2`);

    await page.goto(`${FAKE_GITLAB_URL}/acme/web/-/issues/2`);
    await ada.say("opens the issue: the words, the screenshot GitLab keeps, and a link back");
    await expect(page.getByRole("heading", { name: "Coupon code is ignored at checkout" })).toBeVisible();
    const image = page.locator("article img").first();
    await expect(image).toHaveAttribute("src", /\/acme\/web\/uploads\//);
    expect(await image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await expect(page.locator("article")).toContainText("TypeError: cart.total is undefined");
  });

  await test.step("closing the issue in GitLab resolves the report", async () => {
    await page.goto(`${FAKE_GITLAB_URL}/issues`);
    await ada.say("closes the issue in GitLab");
    await page.getByRole("button", { name: "Close 7:2" }).click();
    await expect(page.locator("#said")).toContainText("answered 200");

    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await expect(page.getByRole("button", { name: "Resolved", exact: true })).toBeVisible();
  });

  await test.step("reopening the report reopens the issue", async () => {
    await ada.say("reopens the report in Tellfix");
    await page.getByRole("button", { name: "Resolved", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Open\b/ }).click();
    await expect(page.getByRole("button", { name: "Open", exact: true })).toBeVisible();
    await expect(async () => {
      await page.goto(`${FAKE_GITLAB_URL}/issues`);
      await expect(page.getByRole("button", { name: "Close 7:2" })).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await test.step("stopping removes the project hook", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await card.getByRole("button", { name: "Configure" }).click();
    await ada.say("stops sending reports to GitLab");
    await card.getByRole("button", { name: "Stop sending" }).click();
    // The card asks before it stops: the second "Stop sending" is the confirmation.
    await card.getByRole("button", { name: "Stop sending" }).last().click();
    await expect(card.getByRole("button", { name: "Choose a project" })).toBeVisible();
    await page.goto(`${FAKE_GITLAB_URL}/issues`);
    await expect(page.locator("#hooks")).toHaveText("No hooks.");
  });

  await ada.context.close();
});
