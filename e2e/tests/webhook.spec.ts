import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";

import { expect, test } from "@playwright/test";

import { WEBHOOK_RECEIVER_PORT } from "../env.ts";
import { person, signIn } from "./people.ts";
import { sendReport } from "./report.ts";
import { seed } from "./seed.ts";

// Webhooks end to end: a Customer pastes their automation's URL in Settings,
// sends a test report, and a report sent the way a host app sends it arrives
// at that URL as signed JSON. A second URL takes status changes only, and
// rolling a secret signs with both for a day. The receiver is this test's
// own server.

interface Delivery {
  headers: Record<string, string | string[] | undefined>;
  raw: string;
  body: { type: string; data: Record<string, unknown> };
}

const received: Delivery[] = [];
let server: Server;

test.beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")));
    req.on("end", () => {
      received.push({ headers: req.headers, raw, body: JSON.parse(raw) as Delivery["body"] });
      res.writeHead(200, { "content-type": "application/json" }).end('{"status":"success"}');
    });
  });
  await new Promise<void>((resolve) => server.listen(WEBHOOK_RECEIVER_PORT, resolve));
});

test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

/** One signature as Standard Webhooks libraries check it: base64
 *  HMAC-SHA256 of "id.timestamp.body". A header can carry several. */
function signature(secret: string, d: Delivery): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const signed = `${String(d.headers["webhook-id"])}.${String(d.headers["webhook-timestamp"])}.${d.raw}`;
  return `v1,${createHmac("sha256", key).update(signed).digest("base64")}`;
}

test("a report from the app is POSTed, signed, to the webhook the Customer added", async ({
  browser,
  request,
}, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-webhook.ts");
  const ada = await person(browser, testInfo, "Ada", email);
  const { page } = ada;
  const card = page.locator("div.rounded-xl", { hasText: "Webhook" }).last();
  const hookUrl = `http://localhost:${WEBHOOK_RECEIVER_PORT}/hooks/catch/1/contoso`;
  let secret = "";

  await test.step("sign in", async () => {
    await ada.say("signs in with an emailed code");
    await signIn(ada);
  });

  await test.step("add the webhook", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await card.getByRole("button", { name: "Configure" }).click();
    await ada.say("adds the URL Zapier gave her as a webhook");
    await card.getByRole("button", { name: "Add webhook" }).click();
    await card.getByLabel("URL").fill(hookUrl);
    await card.getByRole("button", { name: "Send reports here" }).click();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
    await expect(card.getByText("localhost:8795/…toso")).toBeVisible();
    // The secret shows straight away, to copy into her own server.
    await expect(card.getByText(hookUrl)).toBeVisible();
    secret = (await card.getByText(/^whsec_/).textContent()) ?? "";
    expect(secret).toMatch(/^whsec_/);
    await card.screenshot({ path: testInfo.outputPath("webhook-card.png") });
  });

  await test.step("send a test report", async () => {
    await ada.say("sends a test report, for Zapier to learn the fields from");
    await card.getByRole("button", { name: "Send a test report" }).click();
    await expect(card.getByText(/Test report sent as msg_test_/)).toBeVisible();
    expect(received).toHaveLength(1);
    expect(received[0]?.body).toMatchObject({ type: "issue.created", data: { id: "test", test: true } });
  });

  await test.step("hide and show the secret again", async () => {
    await page.reload();
    await card.getByRole("button", { name: "Configure" }).click();
    await expect(card.getByText(hookUrl)).toHaveCount(0);
    await card.getByRole("button", { name: "Show URL and signing secret" }).click();
    await expect(card.getByText(secret)).toBeVisible();
  });

  let issueId = "";
  await test.step("the app sends a report", async () => {
    await ada.say("a customer reports a problem from the app, with a screenshot");
    issueId = await sendReport(request, page, { projectKey, text: "Checkout button does nothing", site: "contoso" });
  });

  await test.step("it arrived at the webhook, signed", async () => {
    await expect.poll(() => received.length, { timeout: 15_000 }).toBe(2);
    const hook = received[1]!;
    expect(hook.headers["webhook-id"]).toBe(`msg_${issueId}`);
    expect(hook.headers["webhook-signature"]).toBe(signature(secret, hook));
    expect(hook.body).toMatchObject({
      type: "issue.created",
      data: {
        id: issueId,
        test: false,
        projectId,
        text: "Checkout button does nothing",
        reporter: { name: "Ana Lima", email: "ana@contoso.example" },
        fields: { Plan: "Business" },
      },
    });
    const links = (hook.body.data as { links: { screenshot: string } }).links;
    const shot = await request.get(links.screenshot);
    expect(shot.status()).toBe(200);

    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await ada.say("sees on the report that it went to the webhook");
    await expect(page.getByText("Sent to webhook")).toBeVisible();
  });

  const zap = card.getByRole("region", { name: "Webhook localhost:8795/…toso" });
  const agent = card.getByRole("region", { name: "Webhook localhost:8795/…gent" });
  const agentUrl = `http://localhost:${WEBHOOK_RECEIVER_PORT}/hooks/catch/2/coding-agent`;

  await test.step("add a second webhook, for status changes only", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await card.getByRole("button", { name: "Configure" }).click();
    await ada.say("adds a second URL, for her coding agent, that hears when a report's status changes");
    await card.getByRole("button", { name: "Add another webhook" }).click();
    await card.getByLabel("URL").fill(agentUrl);
    await card.getByRole("button", { name: "Send reports here" }).click();
    await expect(agent.getByText("Sending", { exact: true })).toBeVisible();
    await expect(zap.getByText("Sending", { exact: true })).toBeVisible();
    await agent.getByLabel(/^New reports/).uncheck();
    await agent.getByLabel(/^Report status changes/).check();
    await agent.getByRole("button", { name: "Save" }).click();
    await expect(agent.getByLabel(/^Report status changes/)).toBeChecked();
    await page.reload();
    await card.getByRole("button", { name: "Configure" }).click();
    await expect(agent.getByLabel(/^New reports/)).not.toBeChecked();
    await expect(agent.getByLabel(/^Report status changes/)).toBeChecked();
    await expect(zap.getByLabel(/^New reports/)).toBeChecked();
    await expect(zap.getByLabel(/^Report status changes/)).not.toBeChecked();
    await card.screenshot({ path: testInfo.outputPath("webhook-card-two.png") });
  });

  await test.step("resolving the report reaches the second webhook only", async () => {
    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await ada.say("resolves the report; the agent's webhook hears it, Zapier's doesn't");
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page.getByRole("menuitem", { name: "Resolved" }).click();
    await expect.poll(() => received.length, { timeout: 15_000 }).toBe(3);
    const hook = received[2]!;
    expect(hook.body).toMatchObject({
      type: "issue.status_changed",
      data: { id: issueId, change: { from: "new", to: "resolved", actor: { type: "user" } } },
    });
    expect(String(hook.headers["webhook-id"])).not.toBe(`msg_${issueId}`);
  });

  await test.step("roll the first webhook's secret", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await card.getByRole("button", { name: "Configure" }).click();
    await ada.say("rolls the Zapier webhook's secret: for a day, requests carry both signatures");
    await zap.getByRole("button", { name: "Show URL and signing secret" }).click();
    await zap.getByRole("button", { name: "Roll secret" }).click();
    await expect(zap.getByText("Old secret")).toBeVisible();
    await expect(zap.getByText(secret)).toBeVisible();
    await expect(zap.getByText(/signed with both secrets until/)).toBeVisible();
    const rolled =
      (await zap
        .getByText(/^whsec_/)
        .first()
        .textContent()) ?? "";
    expect(rolled).toMatch(/^whsec_/);
    expect(rolled).not.toBe(secret);
    await card.screenshot({ path: testInfo.outputPath("webhook-card-rolled.png") });

    await zap.getByRole("button", { name: "Send a test report" }).click();
    await expect(zap.getByText(/Test report sent as msg_test_/)).toBeVisible();
    await expect.poll(() => received.length).toBe(4);
    const hook = received[3]!;
    expect(String(hook.headers["webhook-signature"]).split(" ")).toEqual([
      signature(rolled, hook),
      signature(secret, hook),
    ]);
  });

  await test.step("pause it", async () => {
    await ada.say("pauses the Zapier webhook");
    await zap.getByLabel("Send every new report").uncheck();
    await zap.getByRole("button", { name: "Save" }).click();
    await expect(zap.getByText("Paused", { exact: true })).toBeVisible();
    await expect(agent.getByText("Sending", { exact: true })).toBeVisible();
  });

  await test.step("remove them", async () => {
    await ada.say("removes both webhooks");
    await zap.getByRole("button", { name: "Remove", exact: true }).click();
    await zap.getByRole("button", { name: "Remove webhook", exact: true }).click();
    await expect(zap).toHaveCount(0);
    await agent.getByRole("button", { name: "Remove", exact: true }).click();
    await agent.getByRole("button", { name: "Remove webhook", exact: true }).click();
    await expect(card.getByRole("button", { name: "Add webhook" })).toBeVisible();
  });

  await ada.context.close();
});
