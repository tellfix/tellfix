import { expect, test } from "@playwright/test";

import { API_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { seed } from "./seed.ts";

// Review links end to end: an agency makes a link for its client in Settings,
// a report sent with it names the client in the dashboard, and revoking the
// link or making the project link-only takes effect on the next request.

test("an agency's client reports through a review link, until it is revoked", async ({
  browser,
  request,
}, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-review-links.ts");
  const ada = await person(browser, testInfo, "Ada", email);
  const { page } = ada;
  const section = page.locator("section", { hasText: "Review links" });
  let token = "";

  const access = async (reviewToken?: string) => {
    const res = await request.post(`${API_URL}/ingest/access`, {
      headers: { "content-type": "text/plain;charset=UTF-8" },
      data: JSON.stringify({ projectKey, ...(reviewToken && { reviewToken }) }),
    });
    expect(res.status()).toBe(200);
    return (await res.json()) as { show: boolean; review: string };
  };

  await test.step("sign in", async () => {
    await ada.say("signs in with an emailed code");
    await signIn(ada);
  });

  await test.step("make a link for the client", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=install`);
    await expect(section.getByText("No review links yet.")).toBeVisible();
    await ada.say("makes a review link for Dana at Client Co");
    await section.getByLabel("Reviewer name").fill("Dana at Client Co");
    await section.getByLabel("Reviewer email").fill("dana@client.example");
    await section.getByRole("button", { name: "Create link" }).click();
    await expect(section.getByText("Copy the link for Dana at Client Co now.")).toBeVisible();
    await section.getByLabel("Page the link opens").fill("https://staging.client.example/");
    const link = (await section.getByLabel("New review link").textContent()) ?? "";
    expect(link).toMatch(/^https:\/\/staging\.client\.example\/\?tellfix_review=tfr_[A-Za-z0-9_-]{43}$/);
    token = new URL(link).searchParams.get("tellfix_review") ?? "";
    await expect(section.getByText("Active")).toBeVisible();
    await section.scrollIntoViewIfNeeded();
    await section.screenshot({ path: testInfo.outputPath("review-links-settings.png") });
  });

  await test.step("the client's report names them", async () => {
    expect(await access(token)).toMatchObject({ show: true, review: "valid" });
    const res = await request.post(`${API_URL}/ingest`, {
      multipart: {
        json: JSON.stringify({
          projectKey,
          kind: "bug",
          text: "The hero image is cut off on my phone",
          reviewToken: token,
          metadata: {
            url: "https://staging.client.example/",
            title: "Client Co",
            viewport: { width: 390, height: 844 },
            devicePixelRatio: 3,
            userAgent: "Mozilla/5.0 (iPhone) Safari/605.1.15",
            language: "en-US",
            timezone: "America/Chicago",
            consoleErrors: [],
          },
        }),
        screenshot: { name: "s.png", mimeType: "image/png", buffer: await page.screenshot() },
      },
    });
    expect(res.status()).toBe(201);
    const { id } = (await res.json()) as { id: string };

    await ada.say("opens the client's report");
    await page.goto(`/projects/${projectId}/issues/${id}`);
    const card = page.locator("div.mb-6", { hasText: "Reported by" });
    await expect(card.getByText("Review link")).toBeVisible();
    await expect(card.getByText("Dana at Client Co").first()).toBeVisible();
    await expect(card.getByText("dana@client.example").first()).toBeVisible();
    await card.screenshot({ path: testInfo.outputPath("review-links-report.png") });
  });

  await test.step("revoke it", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=install`);
    await ada.say("revokes the link once the review is over");
    await section.getByRole("button", { name: "Revoke Dana at Client Co" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Revoke link" }).click();
    await expect(section.getByText("Revoked", { exact: true })).toBeVisible();
    expect(await access(token)).toMatchObject({ show: true, review: "invalid" });
  });

  await test.step("show the widget only to review-link visitors", async () => {
    await ada.say("shows the widget only to visitors with a review link");
    const linkOnly = section.getByLabel("Show the widget only to visitors with a review link");
    await linkOnly.click();
    await page.getByRole("dialog").getByRole("button", { name: "Enable link-only mode" }).click();
    await expect(linkOnly).toBeChecked();
    await expect(section.getByText(/No active review links exist/)).toBeVisible();
    await expect.poll(async () => (await access()).show).toBe(false);
    await section.screenshot({ path: testInfo.outputPath("review-links-settings-revoked.png") });
  });
});
