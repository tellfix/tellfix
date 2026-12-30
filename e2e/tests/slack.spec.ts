import { expect, test } from "@playwright/test";

import { API_URL, DASHBOARD_URL, FAKE_SLACK_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { sendReport } from "./report.ts";
import { seed } from "./seed.ts";

// Slack end to end, against the local fake (backend/scripts/fake-slack.ts): a
// Customer adds the app to a workspace on Slack's own screen, picks a
// channel, and a report sent the way a host app sends it is posted there.
// Someone in Slack triages it from the message, and a change in Tellfix shows
// there. Removing the app in Slack takes the connection away again.

test("a report from the app is posted in the Slack channel the Customer picked", async ({
  browser,
  request,
}, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-slack.ts");
  const ada = await person(browser, testInfo, "Ada", email);
  const { page } = ada;
  const card = page.locator("div.rounded-xl", { hasText: "Slack" }).last();

  await test.step("sign in", async () => {
    await ada.say("signs in with an emailed code");
    await signIn(ada);
  });

  await test.step("cancel on Slack's screen", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await page.getByRole("button", { name: "Slack", exact: true }).click();
    await ada.say("starts connecting Slack, then cancels on Slack's screen");
    await card.getByRole("button", { name: "Connect Slack" }).click();
    await expect(page.getByRole("heading", { name: /Tellfix is requesting permission/ })).toBeVisible();
    for (const scope of ["chat:write", "chat:write.public", "channels:read", "groups:read"]) {
      await expect(page.getByText(scope, { exact: true })).toBeVisible();
    }
    await page.getByRole("link", { name: "Cancel" }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/settings\\?tab=destinations$`));
    await expect(card.getByText("Slack wasn't connected")).toBeVisible();
  });

  await test.step("add the app to the workspace", async () => {
    await ada.say("connects Slack and allows the app in the Acme workspace");
    await card.getByRole("button", { name: "Connect Slack" }).click();
    await page.getByRole("link", { name: "Allow" }).click();
    await expect(card.getByText("Slack connected. Pick a channel below.")).toBeVisible();
    await expect(card.getByText("Acme", { exact: true })).toBeVisible();
  });

  await test.step("pick the channels and save", async () => {
    await ada.say("picks #bugs for reports and #feature-requests for feature requests");
    // the list opens in a portal, outside the card
    await card.getByRole("combobox", { name: "Channel", exact: true }).click();
    await expect(page.getByRole("option", { name: "#triage (private)" })).toBeVisible();
    await expect(page.getByRole("option", { name: "#old-feedback" })).toHaveCount(0);
    await page.getByRole("option", { name: "#bugs" }).click();
    await card.getByRole("combobox", { name: "Feature requests channel" }).click();
    await page.getByRole("option", { name: "#feature-requests" }).click();
    await card.getByRole("checkbox", { name: /Interactive triage controls/ }).check();
    await expect(card.getByRole("checkbox", { name: /Post thread updates/ })).toBeChecked();
    await card.getByRole("button", { name: "Send reports to #bugs" }).click();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
    await expect(card.getByRole("combobox", { name: "Channel", exact: true })).toHaveText("#bugs");
  });

  await test.step("send a test report", async () => {
    await ada.say("sends a test report to see where it lands");
    await card.getByRole("button", { name: "Send a test report" }).click();
    await expect(card.getByText("Test report posted")).toBeVisible();
    await expect(card.getByRole("link", { name: "see it in Slack" })).toHaveAttribute(
      "href",
      new RegExp(`^${FAKE_SLACK_URL}/archives/C0BUGS0001/p\\d+$`),
    );
  });

  let issueId = "";
  await test.step("the app sends a report", async () => {
    await ada.say("a customer reports a problem from the app, with a screenshot");
    // What an end-user types must not ping anyone.
    issueId = await sendReport(request, page, {
      projectKey,
      text: "Checkout button does nothing <!channel> @here",
      site: "northwind",
    });
  });

  await test.step("it was posted in Slack", async () => {
    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await ada.say("sees the report was posted in Slack");
    const delivered = page.getByRole("link", { name: "Slack message" });
    await expect(async () => {
      await page.reload();
      await expect(delivered).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    const href = await delivered.getAttribute("href");
    expect(href).toContain(`${FAKE_SLACK_URL}/archives/C0BUGS0001/p`);

    await page.goto(href ?? "");
    await ada.say("opens the message in #bugs: what was said, who said it, the screenshot, and a link back");
    const message = page.locator("article.linked");
    await expect(message.getByRole("heading", { name: /Checkout button does nothing/ })).toBeVisible();
    for (const text of ["Ana Lima", "Business", "TypeError: cart.total is undefined"]) {
      await expect(message.getByText(text).first()).toBeVisible();
    }
    // The screenshot loaded from a link Slack can fetch with no cookie.
    const image = message.locator("img").first();
    await expect(image).toBeVisible();
    expect(await image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await expect(message.getByRole("link", { name: /Tellfix/ }).first()).toHaveAttribute("href", new RegExp(issueId));
    // Typed text stayed text: nothing became a mention.
    await expect(message.getByText("<!channel>")).toBeVisible();
    await expect(message.locator("mark.mention")).toHaveCount(0);
  });

  await test.step("triage from the Slack message", async () => {
    const message = page.locator("article.linked");
    const href = page.url();
    // Tellfix updates the message after it answers the click.
    const shows = (text: string) =>
      expect(async () => {
        await page.goto(href);
        await expect(message.getByText(text)).toBeVisible({ timeout: 1000 });
      }).toPass({ timeout: 15_000 });

    await ada.say("a teammate closes it from Slack, with a reason");
    await expect(message.getByText("Status: New · Priority: None · Assignee: Unassigned")).toBeVisible();
    await message.getByRole("combobox", { name: "Status" }).selectOption({ label: "Closed (Can't reproduce)" });
    await shows("maya changed Status from New to Closed (Can't reproduce) via Slack.");
    await expect(message.getByText("Status: Closed (Can't reproduce) · Priority: None")).toBeVisible();
    await expect(message.getByRole("combobox", { name: "Status" })).toHaveValue("closed:not_reproducible");

    await ada.say("changes the priority in Tellfix, and the Slack message follows");
    const patched = await page.request.patch(`${API_URL}/api/issues/${issueId}`, {
      headers: { origin: DASHBOARD_URL },
      data: { priority: "high" },
    });
    expect(patched.status()).toBe(200);
    expect(await patched.json()).toMatchObject({ status: "closed", closeReason: "not_reproducible" });
    await shows("Ada Lovelace updated Priority to High in Tellfix.");
    await expect(message.getByText("Priority: High")).toBeVisible();
  });

  await test.step("removing the app in Slack disconnects it", async () => {
    await page.goto(`${FAKE_SLACK_URL}/apps`);
    await ada.say("removes the app from the workspace in Slack");
    await page.getByRole("button", { name: "Remove app" }).click();
    await expect(page.getByText("Not installed in Acme.")).toBeVisible();

    await ada.say("back in Settings, Slack is no longer connected");
    await expect(async () => {
      await page.goto(`/projects/${projectId}/settings?tab=destinations`);
      await page.getByRole("button", { name: "Slack", exact: true }).click();
      await expect(card.getByRole("button", { name: "Connect Slack" })).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 15_000 });
  });

  await ada.context.close();
});
