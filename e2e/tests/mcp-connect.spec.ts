import { createHash, randomBytes } from "node:crypto";

import { expect, test } from "@playwright/test";

import { API_URL } from "../env.ts";
import { person, signIn } from "./people.ts";

// Connecting an MCP client (Claude, ChatGPT, Cursor...) with OAuth, end to
// end. This file stands in for the client: it registers, sends its person's
// browser to /api/oauth/authorize, and once they approve on the dashboard's
// /connect page, trades the code it gets back for a token and calls /mcp.

const CALLBACK = "http://127.0.0.1:43219/callback";

async function registerClient(name: string): Promise<string> {
  const res = await fetch(`${API_URL}/api/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: name, redirect_uris: [CALLBACK], token_endpoint_auth_method: "none" }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

function authorizeUrl(clientId: string, challenge: string, state: string): string {
  const url = new URL(`${API_URL}/api/oauth/authorize`);
  for (const [name, value] of Object.entries({
    response_type: "code",
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    resource: `${API_URL}/mcp`,
  })) {
    url.searchParams.set(name, value);
  }
  return url.toString();
}

test("an AI app is approved on /connect, gets a token, and reaches /mcp", async ({ browser }, testInfo) => {
  const dana = await person(browser, testInfo, "Dana", "dana.mcp@acme.test");
  const { page } = dana;
  // Nothing listens on the client's loopback port: answer for it.
  await page.route(`${CALLBACK}**`, (route) => route.fulfill({ status: 200, body: "You can close this tab." }));

  const clientId = await registerClient("Claude Test");
  const { verifier, challenge } = pkce();

  await test.step("the client's link survives signing in", async () => {
    await page.goto(authorizeUrl(clientId, challenge, "st-1"));
    await dana.say("connects Tellfix from her AI app, and signs in");
    await signIn(dana);
    await expect(page).toHaveURL(/\/connect\?request=/);
  });

  let code = "";
  await test.step("sees what is asking and where it returns to, and approves", async () => {
    await expect(page.getByRole("heading", { name: "Connect Claude Test to Tellfix?" })).toBeVisible();
    await expect(page.getByText("127.0.0.1:43219")).toBeVisible();
    await expect(page.getByText(dana.email)).toBeVisible();
    await dana.say("checks the app's name, and approves");
    await page.getByRole("button", { name: "Approve" }).click();
    await page.waitForURL(`${CALLBACK}**`);
    const back = new URL(page.url());
    expect(back.searchParams.get("state")).toBe("st-1");
    expect(back.searchParams.get("iss")).toBe(API_URL);
    code = back.searchParams.get("code") ?? "";
    expect(code).not.toBe("");
  });

  await test.step("the client trades the code for a token that works on /mcp", async () => {
    const res = await fetch(`${API_URL}/api/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        client_id: clientId,
        redirect_uri: CALLBACK,
      }),
    });
    expect(res.status).toBe(200);
    const { access_token: token } = (await res.json()) as { access_token: string };
    const listed = await fetch(`${API_URL}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(listed.status).toBe(200);
    expect(await listed.text()).toContain("list_issues");
  });

  await test.step("the app is listed under API tokens", async () => {
    await page.goto("/account/tokens");
    await expect(page.getByRole("listitem").filter({ hasText: "Claude Test (MCP)" })).toBeVisible();
  });

  await dana.context.close();
});

test("an AI app someone denies, and a request that has run out", async ({ browser }, testInfo) => {
  const sam = await person(browser, testInfo, "Sam", "sam.mcp@acme.test");
  const { page } = sam;
  await page.route(`${CALLBACK}**`, (route) => route.fulfill({ status: 200, body: "You can close this tab." }));
  await page.goto("/");
  await signIn(sam);

  await test.step("denying sends the client an error and no code", async () => {
    await page.goto(authorizeUrl(await registerClient("Unknown App"), pkce().challenge, "st-2"));
    await expect(page.getByRole("heading", { name: "Connect Unknown App to Tellfix?" })).toBeVisible();
    await sam.say("did not start this, and denies it");
    await page.getByRole("button", { name: "Deny" }).click();
    await page.waitForURL(`${CALLBACK}**`);
    const back = new URL(page.url());
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.has("code")).toBe(false);
  });

  await test.step("a link whose request is not one says so", async () => {
    await page.goto("/connect?request=not-a-request");
    await expect(page.getByRole("heading", { name: "This request has expired" })).toBeVisible();
  });

  await sam.context.close();
});
