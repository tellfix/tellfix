import { createServer, type Server } from "node:http";

import { expect, test, type APIRequestContext, type Browser, type TestInfo } from "@playwright/test";

import { CHAT_RECEIVER_PORT } from "../env.ts";
import { person, signIn } from "./people.ts";
import { sendReport } from "./report.ts";
import { seed } from "./seed.ts";

// Microsoft Teams and Discord end to end: a Customer pastes the URL the
// channel gave (a Teams workflow's, a Discord webhook's) in Settings, sends a
// test report, and a report sent the way a host app sends it is posted there.
// This test's own server stands in for both: the e2e backend allows private
// URLs (WEBHOOKS_ALLOW_PRIVATE_URLS), which lifts the platforms' host check.

interface Post {
  path: string;
  body: Record<string, unknown>;
}

const posts: Post[] = [];
let server: Server;

test.beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")));
    req.on("end", () => {
      const path = req.url ?? "/";
      const discord = path.startsWith("/api/webhooks/");
      const json = (body: unknown) => {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
      };
      // Discord answers a GET of a webhook's URL with what it is.
      if (req.method === "GET") {
        json({ id: "1", type: 1, name: "Bug reports", guild_id: "111", channel_id: "222" });
        return;
      }
      posts.push({ path, body: JSON.parse(raw) as Record<string, unknown> });
      if (discord) json({ id: `msg${posts.length}`, channel_id: "222" });
      // Teams' Workflows answers 202, with no body.
      else res.writeHead(202).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(CHAT_RECEIVER_PORT, resolve));
});

test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const PLATFORMS = {
  teams: {
    chat: "teams",
    name: "Microsoft Teams",
    url: `http://localhost:${CHAT_RECEIVER_PORT}/workflows/0a1b2c3d4e5f/triggers/manual/paths/invoke?sig=x`,
    label: "Workflow …4e5f",
    sent: "Sent to Microsoft Teams",
  },
  discord: {
    chat: "discord",
    name: "Discord",
    url: `http://localhost:${CHAT_RECEIVER_PORT}/api/webhooks/1/token`,
    label: "Bug reports",
    sent: "Discord message",
  },
} as const;

type Platform = (typeof PLATFORMS)[keyof typeof PLATFORMS];

test("a report from the app is posted in the Microsoft Teams channel the Customer added", ({
  browser,
  request,
}, testInfo) => postsIn(PLATFORMS.teams, { browser, request }, testInfo));

test("a report from the app is posted in the Discord channel the Customer added", ({ browser, request }, testInfo) =>
  postsIn(PLATFORMS.discord, { browser, request }, testInfo));

async function postsIn(
  p: Platform,
  { browser, request }: { browser: Browser; request: APIRequestContext },
  testInfo: TestInfo,
) {
  const { projectId, projectKey, email } = seed("seed-e2e-chat.ts", { CHAT: p.chat });
  const ada = await person(browser, testInfo, "Ada", email);
  const { page } = ada;
  const card = page.locator("div.rounded-xl", { hasText: p.name }).last();
  const mine = () => posts.filter((post) => p.url.includes(post.path.split("?")[0]!));
  const before = mine().length;

  await test.step("sign in", async () => {
    await ada.say("signs in with an emailed code");
    await signIn(ada);
  });

  await test.step(`add ${p.name}`, async () => {
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await page.getByRole("button", { name: p.name, exact: true }).click();
    await ada.say(`pastes the URL the ${p.name} channel gave her`);
    await card.getByRole("button", { name: `Add ${p.name}` }).click();
    await card.getByLabel("URL", { exact: true }).fill(p.url);
    await card.getByRole("button", { name: "Send reports here" }).click();
    await expect(card.getByText("Sending", { exact: true })).toBeVisible();
    await expect(card.getByText(p.label)).toBeVisible();
    // The URL is the key to the channel: it isn't shown again.
    await expect(card.getByText(p.url)).toHaveCount(0);
    await card.screenshot({ path: testInfo.outputPath(`${p.chat}-card.png`) });
  });

  await test.step("send a test report", async () => {
    await ada.say("sends a test report to see how one looks");
    await card.getByRole("button", { name: "Send a test report" }).click();
    await expect(card.getByText(/Test report posted/)).toBeVisible();
    expect(mine()).toHaveLength(before + 1);
  });

  let issueId = "";
  await test.step("the app sends a report", async () => {
    await ada.say("a customer reports a problem from the app, with a screenshot");
    issueId = await sendReport(request, page, { projectKey, text: "Checkout button does nothing", site: p.chat });
  });

  await test.step(`it was posted in ${p.name}`, async () => {
    await expect.poll(() => mine().length, { timeout: 15_000 }).toBe(before + 2);
    const body = JSON.stringify(mine().at(-1)!.body);
    expect(body).toContain("Checkout button does nothing");
    expect(body).toContain(issueId);
    if (p.chat === "discord") expect(mine().at(-1)!.body).toMatchObject({ allowed_mentions: { parse: [] } });

    await page.goto(`/projects/${projectId}/issues/${issueId}`);
    await ada.say(`sees on the report that it went to ${p.name}`);
    await expect(page.getByText(p.sent)).toBeVisible();
  });

  await test.step("pause it", async () => {
    await page.goto(`/projects/${projectId}/settings?tab=destinations`);
    await card.getByLabel("Send every new report").uncheck();
    await card.getByRole("button", { name: "Save" }).click();
    await expect(card.getByText("Paused", { exact: true })).toBeVisible();
  });

  await test.step("remove it", async () => {
    const remove = card.getByRole("button", { name: "Remove", exact: true });
    const confirm = card.getByRole("alert");
    await remove.click();
    await expect(confirm).toContainText(`Remove ${p.name} ${p.label} from`);
    await card.screenshot({ path: testInfo.outputPath(`${p.chat}-remove.png`) });

    // Backing out keeps it, and puts the focus back on Remove.
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    await expect(remove).toBeFocused();
    await page.reload();
    await expect(card.getByText(p.label)).toBeVisible();

    await remove.click();
    await confirm.getByRole("button", { name: `Remove ${p.name}`, exact: true }).click();
    await expect(page.getByRole("button", { name: p.name, exact: true })).toBeVisible();
  });

  await ada.context.close();
}
