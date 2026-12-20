import { expect, test } from "@playwright/test";

import { API_URL, FAKE_SHORTCUT_TOKEN, FAKE_SHORTCUT_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { seed } from "./seed.ts";

// Shortcut end to end, against the local fake (backend/scripts/
// fake-shortcut.ts): a Customer connects with an API token, which also adds
// the workspace's webhook, and picks a workflow. A report sent the way a host
// app sends it lands as a bug story with its screenshot uploaded; moving the
// story to a done state in Shortcut resolves the report, and reopening the
// report in Tellfix moves the story back.

test("a report becomes a Shortcut story, and its status syncs both ways", async ({ browser, request }, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-shortcut.ts");
  const katherine = await person(browser, testInfo, "Katherine", email);
  const { page } = katherine;
  const card = page.locator("div.rounded-xl", { hasText: "Shortcut" }).last();

  await test.step("sign in", async () => {
    await katherine.say("signs in with an emailed code");
    await signIn(katherine);
  });

  await test.step("connect Shortcut with an API token", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await page.getByRole("button", { name: "Shortcut", exact: true }).click();
    await katherine.say("connects Shortcut with an API token");
    await card.getByLabel("API token").fill(FAKE_SHORTCUT_TOKEN);
    await card.getByRole("button", { name: "Connect" }).click();
    await expect(card.getByText("Acme · token")).toBeVisible();
    await expect(card.getByText("the webhook was added with your token")).toBeVisible();
  });

  await test.step("pick the workflow and save", async () => {
    await katherine.say("picks the Engineering workflow and the Web team; new stories start ready for development");
    // the list opens in a portal, outside the card
    await card.getByRole("combobox", { name: "Workflow", exact: true }).click();
    await page.getByRole("option", { name: "Engineering" }).click();
    await expect(card.getByRole("combobox", { name: "New stories start in" })).toHaveText("Ready for Development");
    await expect(card.getByRole("combobox", { name: "Resolved reports move to" })).toHaveText("Completed");
    await card.getByRole("combobox", { name: "Team", exact: true }).click();
    await page.getByRole("option", { name: "Web" }).click();
    await card.getByRole("button", { name: "Send reports to Shortcut" }).click();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
  });

  await test.step("send a test report", async () => {
    await katherine.say("sends a test report to see where it lands");
    await card.getByRole("button", { name: "Send a test report" }).click();
    await expect(card.getByText("Test report created")).toBeVisible();
  });

  let issueId = "";
  await test.step("the app sends a report", async () => {
    await katherine.say("a customer reports a problem from the app, with a screenshot");
    const res = await request.post(`${API_URL}/ingest`, {
      multipart: {
        json: JSON.stringify({
          projectKey,
          kind: "bug",
          text: "Export to CSV leaves out the last row",
          metadata: {
            url: "https://app.initech.example/reports/q3",
            title: "Q3 report",
            viewport: { width: 1440, height: 900 },
            devicePixelRatio: 2,
            userAgent: "Mozilla/5.0 Chrome/130",
            language: "en-US",
            timezone: "America/Chicago",
            consoleErrors: ["RangeError: rows.at(-1) is undefined"],
            identity: { id: "u-4", name: "Peter Gibbons", email: "peter@initech.example" },
          },
        }),
        screenshot: { name: "s.png", mimeType: "image/png", buffer: await page.screenshot() },
      },
    });
    expect(res.status()).toBe(201);
    issueId = ((await res.json()) as { id: string }).id;
  });

  let storyUrl = "";
  await test.step("it was filed in Shortcut, screenshot uploaded", async () => {
    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await katherine.say("sees the report was filed as a Shortcut story");
    const delivered = page.getByRole("link", { name: /Shortcut #\d+/ });
    await expect(async () => {
      await page.reload();
      await expect(delivered).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    storyUrl = (await delivered.getAttribute("href")) ?? "";
    expect(storyUrl).toMatch(new RegExp(`^${FAKE_SHORTCUT_URL}/acme/story/\\d+$`));

    await page.goto(storyUrl);
    await katherine.say("opens the story: a bug, with the screenshot uploaded to Shortcut and shown inline");
    await expect(page.getByRole("heading", { name: "Export to CSV leaves out the last row" })).toBeVisible();
    await expect(page.getByText("BUG ·")).toBeVisible();
    await expect(page.getByText("Files (1)")).toBeVisible();
    await expect(page.locator(".rich img").first()).toHaveAttribute("src", new RegExp(`^${FAKE_SHORTCUT_URL}/files/`));
    await expect(page.getByTestId("state")).toHaveText("Ready for Development");
  });

  await test.step("done in Shortcut resolves the report", async () => {
    await katherine.say("moves the story to Completed in Shortcut");
    await page.getByRole("button", { name: "Completed" }).click();
    await expect(page.getByTestId("state")).toHaveText("Completed");

    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await katherine.say("the report in Tellfix is resolved");
    await expect(page.locator("ol", { hasText: "Reported" })).toContainText(
      "Tellfix changed status from New to Resolved",
    );
  });

  await test.step("reopening the report moves the story back", async () => {
    await katherine.say("reopens the report in Tellfix");
    await page.getByRole("button", { name: "Reopen", exact: true }).click();
    await expect(page.locator("ol", { hasText: "Reported" })).toContainText("changed status from Resolved to");

    await katherine.say("the story is back in Ready for Development");
    await expect(async () => {
      await page.goto(storyUrl);
      await expect(page.getByTestId("state")).toHaveText("Ready for Development", { timeout: 1000 });
    }).toPass({ timeout: 15_000 });
  });

  await katherine.context.close();
});
