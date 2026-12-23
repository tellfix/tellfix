import { spawn } from "node:child_process";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { API_URL } from "../env.ts";
import { person, signIn } from "./people.ts";

// `tellfix login` end to end. In the first two tests this file
// stands in for the CLI, to say exactly what goes over the wire: it starts a
// login over the API as a terminal would, a person answers it in the
// dashboard, and the token it then collects works as them until they log that
// machine out from the API tokens page. The third runs the CLI itself
// (packages/cli) against the same backend.

const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

// What the stand-in reads of each answer (packages/shared/src/tokens.ts).
interface DeviceAuthorization {
  device_code: string;
  user_code: string;
  verification_uri_complete: string;
  interval: number;
}
interface Polled {
  access_token?: string;
  token_type?: string;
  error?: string;
}

async function post(path: string, body: Record<string, string>): Promise<Response> {
  return fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function startLogin(clientName: string): Promise<DeviceAuthorization> {
  const res = await post("/api/oauth/device", { client_name: clientName });
  expect(res.status).toBe(200);
  return (await res.json()) as DeviceAuthorization;
}

/** One poll, as the CLI makes every `interval` seconds. */
async function poll(deviceCode: string): Promise<{ status: number; body: Polled }> {
  const res = await post("/api/oauth/token", { grant_type: DEVICE_GRANT_TYPE, device_code: deviceCode });
  return { status: res.status, body: (await res.json()) as Polled };
}

function whoami(token: string): Promise<Response> {
  return fetch(`${API_URL}/api/me`, { headers: { authorization: `Bearer ${token}` } });
}

/** The backend answers a poll that comes sooner than `interval` with
 *  slow_down, so the stand-in CLI waits it out like the real one. */
function wait(seconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, seconds * 1000));
}

test("a terminal logs in through the dashboard, works as that person, and is logged out again", async ({
  browser,
}, testInfo) => {
  const dana = await person(browser, testInfo, "Dana", "dana@acme.test");
  const { page } = dana;

  const login = await startLogin("dana-laptop");
  expect(login.user_code).toMatch(/^[B-DF-HJ-NP-TV-XZ]{4}-[B-DF-HJ-NP-TV-XZ]{4}$/);
  expect((await poll(login.device_code)).body.error).toBe("authorization_pending");
  const polledAt = Date.now();

  await test.step("the link from the terminal survives signing in", async () => {
    await page.goto(login.verification_uri_complete);
    await dana.say("opens the link tellfix login printed, and signs in");
    await signIn(dana);
    await expect(page).toHaveURL(/\/cli\?code=/);
  });

  await test.step("sees what is asking, and approves", async () => {
    await dana.say("checks the code against the terminal, and approves");
    await expect(page.getByRole("heading", { name: "Log in to the Tellfix CLI?" })).toBeVisible();
    await expect(page.getByLabel("Code")).toHaveText(login.user_code);
    await expect(page.getByText("dana-laptop")).toBeVisible();
    await expect(page.getByText(dana.email)).toBeVisible();
    await page.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByRole("heading", { name: "You're logged in" })).toBeVisible();
  });

  let token = "";
  await test.step("the terminal collects its token and is Dana", async () => {
    await wait(Math.max(0, login.interval + 0.5 - (Date.now() - polledAt) / 1000));
    const collected = await poll(login.device_code);
    expect(collected.status).toBe(200);
    expect(collected.body.token_type).toBe("Bearer");
    token = collected.body.access_token ?? "";
    expect(token).toMatch(/^tfx_/);

    const me = await whoami(token);
    expect(me.status).toBe(200);
    expect(((await me.json()) as { via?: string }).via).toBe("token");
    // a device code is good for one token
    expect((await poll(login.device_code)).body.error).toBe("invalid_grant");
    // and a token cannot make or list tokens: that takes the dashboard
    const tokens = await fetch(`${API_URL}/api/tokens`, { headers: { authorization: `Bearer ${token}` } });
    expect(tokens.status).toBe(403);
  });

  await test.step("the machine is listed under API tokens, and logging it out ends the token", async () => {
    await page.getByRole("link", { name: "revoke it under API tokens" }).click();
    await dana.say("finds the laptop under API tokens, and logs it out");
    await expect(page.getByRole("heading", { name: "API tokens" })).toBeVisible();
    const row = page.getByRole("listitem").filter({ hasText: "dana-laptop" });
    await expect(row).toContainText("CLI login");
    await row.getByRole("button", { name: "Log out dana-laptop" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Log out" }).click();
    await expect(row).toHaveCount(0);
    expect((await whoami(token)).status).toBe(401);
  });

  await test.step("a token made by hand is shown once and works", async () => {
    await dana.say("makes a token for CI");
    await page.getByLabel("Token name").fill("GitHub Actions");
    await page.getByRole("combobox", { name: "Expires", exact: true }).click();
    await page.getByRole("option", { name: "30 days", exact: true }).click();
    await page.getByRole("button", { name: "Create token" }).click();
    const made = (await page.getByLabel("New token").textContent())?.trim() ?? "";
    expect(made).toMatch(/^tfx_/);
    expect((await whoami(made)).status).toBe(200);
    const row = page.getByRole("listitem").filter({ hasText: "GitHub Actions" });
    await expect(row).toContainText("Personal token");

    await page.reload();
    await dana.say("reloads: the token itself is never shown again");
    await expect(page.getByRole("listitem").filter({ hasText: "GitHub Actions" })).toBeVisible();
    await expect(page.getByLabel("New token")).toHaveCount(0);
  });

  await dana.context.close();
});

test("a login someone denies, and a code nobody is waiting on", async ({ browser }, testInfo) => {
  const sam = await person(browser, testInfo, "Sam", "sam.cli@acme.test");
  const { page } = sam;
  await signIn(sam);

  const login = await startLogin("unknown-box");

  await test.step("typing the code by hand, in lower case", async () => {
    await page.goto("/cli");
    await sam.say("types the code from the terminal");
    await page.getByLabel("Code from your terminal").fill(login.user_code.toLowerCase().replace("-", " "));
    await expect(page.getByLabel("Code from your terminal")).toHaveValue(login.user_code);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText("unknown-box")).toBeVisible();
  });

  await test.step("denying it ends the login for the terminal", async () => {
    await sam.say("does not recognise the device, and denies it");
    await page.getByRole("button", { name: "Deny" }).click();
    await expect(page.getByRole("heading", { name: "Login denied" })).toBeVisible();
    expect((await poll(login.device_code)).body.error).toBe("access_denied");
  });

  await test.step("a code that was never issued", async () => {
    await page.goto("/cli?code=BBBB-BBBB");
    await sam.say("opens a code nobody is waiting on");
    await expect(page.getByRole("heading", { name: "This code isn't waiting for an answer" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
  });

  await sam.context.close();
});

const BACKEND = join(import.meta.dirname, "../../backend");
const CLI = join(import.meta.dirname, "../../packages/cli/src/bin.ts");

interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs the CLI from source, as a script or an agent would: no terminal, its
 *  login kept in a directory of this test's own. `onStderr` sees what it
 *  prints while it is still running. */
function tellfix(args: string[], configDir: string, onStderr?: (soFar: string) => void): Promise<Ran> {
  return new Promise((resolve, reject) => {
    // tsx is the backend's, so it is run from there, as the seed scripts are.
    const child = spawn("pnpm", ["exec", "tsx", CLI, ...args], {
      cwd: BACKEND,
      env: {
        ...process.env,
        TELLFIX_URL: API_URL,
        TELLFIX_CONFIG_DIR: configDir,
        TELLFIX_TOKEN: "",
        TELLFIX_PROJECT: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
      onStderr?.(stderr);
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

test("the CLI itself logs in, reads and updates a report, and logs out", async ({ browser }, testInfo) => {
  const kim = await person(browser, testInfo, "Kim", "kim.cli@acme.test");
  const { page } = kim;
  const configDir = testInfo.outputPath("tellfix-config");

  await signIn(kim);
  await kim.say("creates the project Shop");
  await page.getByPlaceholder("Project name - e.g. Acme Store").fill("Shop");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]+$/);

  await test.step("before any login, the CLI says so and exits 4", async () => {
    const ran = await tellfix(["whoami"], configDir);
    expect(ran.code).toBe(4);
    expect(ran.stderr).toContain("Not logged in");
  });

  await test.step("tellfix login prints a link, and finishes once it is approved in the dashboard", async () => {
    let seen: (link: string) => void = () => undefined;
    const link = new Promise<string>((resolve) => {
      seen = resolve;
    });
    const login = tellfix(["login", "--name", "kim-terminal"], configDir, (soFar) => {
      const found = /^\s+(http\S+\/cli\?code=\S+)$/m.exec(soFar);
      if (found?.[1]) seen(found[1]);
    });

    await kim.say("runs tellfix login in a terminal, and opens the link it prints");
    await page.goto(await link);
    await expect(page.getByText("kim-terminal")).toBeVisible();
    await kim.say("approves the code the terminal is showing");
    await page.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByRole("heading", { name: "You're logged in" })).toBeVisible();

    const ran = await login;
    expect(ran.stderr).toContain(`Logged in to ${API_URL} as ${kim.email}`);
    expect(ran.code).toBe(0);
    // the token is saved, never printed
    expect(ran.stdout + ran.stderr).not.toContain("tfx_");
  });

  await test.step("whoami, project view, and a report sent by the widget", async () => {
    const who = await tellfix(["whoami", "--json"], configDir);
    expect(who.code).toBe(0);
    expect(JSON.parse(who.stdout)).toMatchObject({ url: API_URL, email: kim.email, tokenFrom: "login" });

    // the only project, so it need not be named
    const viewed = await tellfix(["project", "view", "--json"], configDir);
    expect(viewed.code).toBe(0);
    const project = JSON.parse(viewed.stdout) as { id: string; name: string; key: string };
    expect(project.name).toBe("Shop");

    // A feature request, as the widget posts one: words are enough.
    const form = new FormData();
    form.set(
      "json",
      JSON.stringify({
        projectKey: project.key,
        kind: "feature",
        importance: "important",
        text: "Let me export my orders as CSV",
        metadata: {
          url: "https://shop.acme.test/orders",
          title: "Orders",
          viewport: { width: 1280, height: 800 },
          devicePixelRatio: 2,
          userAgent: "Mozilla/5.0",
          language: "en",
          timezone: "UTC",
          consoleErrors: [],
        },
      }),
    );
    const sent = await fetch(`${API_URL}/ingest`, { method: "POST", body: form });
    expect(sent.status).toBe(201);
    const { id } = (await sent.json()) as { id: string };

    const listed = await tellfix(["issue", "list", "--kind", "feature"], configDir);
    expect(listed.code).toBe(0);
    expect(listed.stdout).toContain(id);
    expect(listed.stdout).toContain("Let me export my orders as CSV");

    const shown = await tellfix(["issue", "view", id], configDir);
    expect(shown.code).toBe(0);
    expect(shown.stdout).toContain("feature request");
    expect(shown.stdout).toContain("https://shop.acme.test/orders (Orders)");

    // and a change made from the terminal is the one the dashboard shows
    const moved = await tellfix(
      ["issue", "update", id, "--status", "in_progress", "--priority", "high", "--json"],
      configDir,
    );
    expect(moved.code).toBe(0);
    expect(JSON.parse(moved.stdout)).toMatchObject([{ id, status: "in_progress", priority: "high" }]);
    await page.goto(`/projects/${project.id}/issues/${id}`);
    await kim.say("opens the report: the terminal's change is there, under her name");
    await expect(page.getByRole("button", { name: "In progress", exact: true })).toBeVisible();
  });

  await test.step("tellfix logout ends the token: the machine is gone from API tokens", async () => {
    await page.goto("/account/tokens");
    await kim.say("sees the terminal under API tokens");
    await expect(page.getByRole("listitem").filter({ hasText: "kim-terminal" })).toBeVisible();

    const out = await tellfix(["logout"], configDir);
    expect(out.code).toBe(0);
    expect((await tellfix(["whoami"], configDir)).code).toBe(4);

    await page.reload();
    await kim.say("after tellfix logout, it is gone");
    await expect(page.getByRole("heading", { name: "API tokens" })).toBeVisible();
    await expect(page.getByText("No tokens yet.")).toBeVisible();
  });

  await kim.context.close();
});
