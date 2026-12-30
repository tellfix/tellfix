import { createServer, type Server } from "node:http";

import { expect, test } from "@playwright/test";

import { API_URL, RULES_RECEIVER_PORT } from "../env.ts";
import { person, signIn } from "./people.ts";
import { sendReport } from "./report.ts";
import { seed } from "./seed.ts";

// Triage rules end to end: a Customer writes rules in Settings, and a report
// sent the way a host app sends it arrives already assigned, prioritised and
// tagged, and is kept from the project's webhook. The receiver is this test's
// own server.

const received: string[] = [];
let server: Server;

test.beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")));
    req.on("end", () => {
      const body = JSON.parse(raw) as { type: string; data: { id: string } };
      if (body.type === "issue.created") received.push(body.data.id);
      res.writeHead(200).end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(RULES_RECEIVER_PORT, resolve));
});

test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test("rules triage a new report and hold it back from the webhook", async ({ browser, request }, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-automations.ts");
  const ada = await person(browser, testInfo, "Ada", email);
  const { page } = ada;
  const settings = `/projects/${projectId}/settings`;
  const rules = page.getByRole("list", { name: "Triage rules" }).getByRole("listitem");
  const pick = async (label: string, option: string) => {
    await page.getByRole("combobox", { name: label, exact: true }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
  };
  const save = () => page.getByRole("button", { name: "Save rule" }).click();
  const report = (text: string) => sendReport(request, page, { projectKey, text, site: "rules" });

  await test.step("sign in, with a tag and a webhook", async () => {
    await signIn(ada);
    const tag = await page.request.post(`${API_URL}/api/projects/${projectId}/tags`, { data: { name: "Checkout" } });
    expect(tag.status()).toBe(201);
    await page.goto(`${settings}?tab=destinations`);
    await page.getByRole("button", { name: "Webhook", exact: true }).click();
    const card = page.locator("div.rounded-xl", { hasText: "Webhook" }).last();
    await card.getByRole("button", { name: "Add webhook" }).click();
    await card.getByLabel("URL").fill(`http://localhost:${RULES_RECEIVER_PORT}/hook`);
    await card.getByRole("button", { name: "Send reports here" }).click();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
  });

  await test.step("write two rules", async () => {
    await page.goto(settings);
    await page.getByRole("button", { name: "Automations", exact: true }).click();
    await expect(page.getByText("No triage rules yet")).toBeVisible();
    await ada.say("cart bugs are urgent, hers, and not for the webhook");
    await page.getByRole("button", { name: "Add rule" }).click();
    await page.getByLabel("Rule name").fill("Cart bugs");
    await pick("Condition 1 field", "Page URL");
    await page.getByRole("textbox", { name: "Condition 1 value" }).fill("/cart");
    await pick("Assign to", "Ada Lovelace");
    await pick("Priority", "Urgent");
    await pick("Add tag", "Checkout");
    await pick("Destinations", "Skip automatic delivery");
    await save();
    await expect(rules).toHaveCount(1);
    await expect(rules.first()).toContainText('URL contains "/cart"');

    await page.getByRole("button", { name: "Add rule" }).click();
    await page.getByLabel("Rule name").fill("Everything else");
    await pick("Priority", "Low");
    await save();
    await expect(rules).toHaveCount(2);
    await page.screenshot({ path: testInfo.outputPath("automations.png") });
  });

  await test.step("the list and the form fit a phone", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Edit Cart bugs" }).click();
    await expect(page.getByLabel("Rule name")).toBeFocused();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await page.screenshot({ path: testInfo.outputPath("phone.png"), fullPage: true });
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  await test.step("move the wider rule first, and find it there after a reload", async () => {
    await page.getByRole("button", { name: "Move Everything else up" }).click();
    await expect(rules.first()).toContainText("Everything else");
    const saved = await page.request.get(`${API_URL}/api/projects/${projectId}/triage-rules`);
    await expect
      .poll(async () => {
        const res = await page.request.get(saved.url());
        return ((await res.json()) as Array<{ name: string }>).map((r) => r.name);
      })
      .toEqual(["Everything else", "Cart bugs"]);
    await page.reload();
    await expect(rules.first()).toContainText("Everything else");
  });

  let held = "";
  await test.step("a report arrives triaged, and says which rule did it", async () => {
    held = await report("Coupon box rejects every code");
    await page.goto(`/projects/${projectId}/issues/${held}`);
    await ada.say("the report is already hers, urgent, and tagged");
    const activity = page.locator("ol", { hasText: "Reported" });
    await expect(activity).toContainText('Rule "Cart bugs" changed priority from No priority to Urgent');
    await expect(activity).toContainText('Rule "Cart bugs" assigned it to Ada Lovelace');
    await expect(activity).toContainText('Rule "Cart bugs" set tags to Checkout');
    await page.screenshot({ path: testInfo.outputPath("report.png") });
  });

  await test.step("with the rule off, the next report reaches the webhook; the held one never did", async () => {
    await page.goto(`${settings}?tab=automations`);
    const toggle = page.getByRole("switch", { name: "Enable Cart bugs" });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    const sent = await report("Cart total is wrong");
    await expect.poll(() => received).toEqual([sent]);
  });
});
