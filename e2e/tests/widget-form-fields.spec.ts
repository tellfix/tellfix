import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { expect, test } from "@playwright/test";

import { API_URL, WIDGET_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { seed } from "./seed.ts";

// A project's own form fields end to end: an admin adds them in Settings, the
// widget on a customer's page asks for them, and the answers reach the report
// and the project's webhook.

interface Hook {
  type: string;
  data: { fields?: Record<string, string> };
}

const received: Hook[] = [];
let server: Server;

test.beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")));
    req.on("end", () => {
      received.push(JSON.parse(raw) as Hook);
      res.writeHead(200).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
});

test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test("fields added in Settings are asked for in the widget and reach the report and the webhook", async ({
  browser,
}, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-widget-form-fields.ts");
  const ada = await person(browser, testInfo, "Ada", email);
  const { page } = ada;
  const shot = (name: string) => testInfo.outputPath(`${name}.png`);

  await test.step("sign in and add a webhook", async () => {
    await signIn(ada);
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await page.getByRole("button", { name: "Webhook", exact: true }).click();
    const card = page.locator("div.rounded-xl", { hasText: "Webhook" }).last();
    await card.getByRole("button", { name: "Add webhook" }).click();
    await card.getByLabel("URL").fill(`http://localhost:${(server.address() as AddressInfo).port}/hook`);
    await card.getByRole("button", { name: "Send reports here" }).click();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
  });

  const section = page.locator("section", { hasText: "Widget form fields" });

  await test.step("add three fields in Settings", async () => {
    await page.goto(`/projects/${projectId}/settings`);
    const add = section.getByRole("button", { name: "Add field" });

    await add.click();
    await expect(section.getByLabel("Label", { exact: true })).toBeFocused();
    await section.getByLabel("Label", { exact: true }).fill("Severity");
    await section.getByLabel("Input type").click();
    await page.getByRole("option", { name: "Dropdown" }).click();
    // typed and never added: kept all the same
    await section.getByLabel(/^Dropdown options/).fill("Low, High");
    await section.getByRole("switch", { name: "Require Severity" }).click();

    await add.click();
    await section.getByLabel("Label", { exact: true }).fill("Plan");

    await add.click();
    await section.getByLabel("Label", { exact: true }).fill("Team size");
    await section.getByLabel("Show on").click();
    await page.getByRole("option", { name: "Features" }).click();

    await section.getByRole("button", { name: "Save changes" }).click();
    await expect(section.getByText("Saved.")).toBeVisible();
    await page.reload();
    await expect(section.getByText("Dropdown (Low, High)")).toBeVisible();
    await expect(section.getByRole("switch", { name: "Require Severity" })).toBeChecked();
    await section.screenshot({ path: shot("settings") });
  });

  // Chromium takes a page the test rewrote for one off the internet, which
  // needs leave to call a server on localhost.
  const site = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    permissions: ["local-network-access"],
  });
  const guest = await site.newPage();
  // The widget's harness page, for this project and this backend.
  await guest.route(`${WIDGET_URL}/index.html`, async (route) => {
    const response = await route.fetch();
    const body = (await response.text())
      .replace(/data-project="[^"]*"/, `data-project="${projectKey}"`)
      .replace(/data-endpoint="[^"]*"/, `data-endpoint="${API_URL}/ingest"`);
    await route.fulfill({ response, body });
  });
  const severity = guest.getByLabel("Severity");

  await test.step("the bug form asks for its own fields, and holds Send for the required one", async () => {
    const access = guest.waitForResponse(`${API_URL}/ingest/access`);
    await guest.goto(`${WIDGET_URL}/index.html`);
    await access;
    // the page sends a "Plan" of its own
    await guest.evaluate(() =>
      (window as unknown as { Tellfix: { setFields(fields: object[]): void } }).Tellfix.setFields([
        { label: "Plan", value: "Business" },
      ]),
    );
    await guest.getByRole("button", { name: "Send feedback" }).click();
    await guest.getByRole("button", { name: /^Screenshot/ }).click();
    await guest.getByRole("button", { name: "Next", exact: true }).click();
    await expect(severity).toBeVisible();
    await expect(guest.getByLabel("Team size")).toHaveCount(0);

    await guest.getByText("Prefer to type?").click();
    await guest.getByRole("textbox").first().fill("Checkout does nothing");
    await guest.getByRole("button", { name: /^Send/ }).click();
    await expect(guest.getByText("Severity is required")).toBeVisible();
    await expect(severity).toBeFocused();
    await guest.screenshot({ path: shot("widget-required") });
  });

  await test.step("the report is sent with the answers", async () => {
    await severity.selectOption("High");
    await expect(guest.getByText("Severity is required")).toHaveCount(0);
    await guest.getByLabel("Plan").fill("Trial");
    await guest.screenshot({ path: shot("widget-filled") });
    const sent = guest.waitForResponse((res) => res.url() === `${API_URL}/ingest` && res.request().method() === "POST");
    await guest.getByRole("button", { name: /^Send/ }).click();
    const response = await sent;
    expect(response.status()).toBe(201);
    const { id } = (await response.json()) as { id: string };

    await page.goto(`/projects/${projectId}/issues/${id}`);
    const card = page.locator("div.mb-6", { hasText: "Reported by" });
    await expect(card.getByText("Severity", { exact: true })).toBeVisible();
    await expect(card.getByText("High", { exact: true })).toBeVisible();
    await expect(card.getByText("Plan (form)", { exact: true })).toBeVisible();
    await card.screenshot({ path: shot("report") });

    await expect.poll(() => received.length, { timeout: 15_000 }).toBe(1);
    expect(received[0]).toMatchObject({
      type: "issue.created",
      data: { fields: { Plan: "Business", Severity: "High", "Plan (form)": "Trial" } },
    });
  });

  await site.close();
});
