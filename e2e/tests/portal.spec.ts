import { expect, test, type Page } from "@playwright/test";

import { API_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { seed } from "./seed.ts";

// The public portal end to end: upvotes only until an admin lets visitors
// send ideas and comment, then an idea reaches the team's reports and not the
// portal, a comment is answered and taken down, on a desktop and on a phone.

const SLUG = "acme-e2e-portal";

test("visitors send ideas and comment once an admin allows it", async ({ browser }, testInfo) => {
  const { projectId, email } = seed("seed-e2e-portal.ts");
  const ada = await person(browser, testInfo, "Ada", email);
  const { page } = ada;
  const visitor = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const guest = await visitor.newPage();
  const shot = (of: Page, name: string) => of.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  let featureId = "";

  await test.step("a portal starts with upvotes only", async () => {
    await signIn(ada);
    await page.goto("/");
    const made = await page.request.post(`${API_URL}/api/projects/${projectId}/features`, {
      data: { title: "Dark mode", description: "For late nights." },
    });
    expect(made.status()).toBe(201);
    featureId = ((await made.json()) as { id: string }).id;
    const published = await page.request.patch(`${API_URL}/api/features/${featureId}`, { data: { isPublic: true } });
    expect(published.status()).toBe(200);
    const on = await page.request.patch(`${API_URL}/api/projects/${projectId}`, {
      data: { portalEnabled: true, portalSlug: SLUG },
    });
    expect(on.status()).toBe(200);

    await guest.goto(`/p/${SLUG}/features`);
    await expect(guest.getByRole("heading", { name: "Dark mode" })).toBeVisible();
    await expect(guest.getByRole("button", { name: "Suggest an idea" })).toHaveCount(0);
    await expect(guest.getByText("0 comments")).toHaveCount(0);
    await shot(guest, "1-upvotes-only");
  });

  await test.step("the admin allows ideas and comments in Settings", async () => {
    await page.goto(`/projects/${projectId}/settings`);
    for (const name of ["Allow guest idea submissions", "Allow public comments"]) {
      const toggle = page.getByRole("switch", { name });
      await expect(toggle).not.toBeChecked();
      await toggle.click();
      await expect(toggle).toBeChecked();
    }
    await shot(page, "2-settings");
  });

  await test.step("an idea reaches the team, and not the portal", async () => {
    await guest.reload();
    await guest.getByRole("button", { name: "Suggest an idea" }).click();
    const dialog = guest.getByRole("dialog", { name: "Suggest an idea" });
    await expect(dialog.getByLabel("Title")).toBeFocused();
    await dialog.getByLabel("Title").fill("Offline mode");
    await dialog.getByLabel("Description").fill("<b>For flights</b>");
    await dialog.getByLabel("Your name").fill("Maya");
    await shot(guest, "3-suggest");
    await dialog.getByRole("button", { name: "Submit idea" }).click();
    await expect(dialog.getByText("Thanks for your suggestion")).toBeVisible();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toHaveCount(0);
    await guest.reload();
    await expect(guest.getByRole("heading", { name: "Dark mode" })).toBeVisible();
    await expect(guest.getByText("Offline mode")).toHaveCount(0);

    await page.goto(`/projects/${projectId}/features`);
    await expect(page.getByText("Offline mode").first()).toBeVisible();
    await shot(page, "4-idea-waiting");
  });

  await test.step("the keyboard focus ring on a feature's row shows whole, inside the list's clipped box", async () => {
    const row = page.getByRole("link", { name: /Dark mode/ });
    // a key press first, so the focus counts as the keyboard's
    await page.keyboard.press("Tab");
    await row.focus();
    const ring = await row.evaluate((el) => {
      const { outlineStyle, outlineWidth, outlineOffset } = getComputedStyle(el);
      return { outlineStyle, outlineWidth, outlineOffset };
    });
    expect(ring).toEqual({ outlineStyle: "solid", outlineWidth: "3px", outlineOffset: "-3px" });
  });

  await test.step("a visitor comments beside the list", async () => {
    await guest.getByRole("button", { name: "0 comments" }).click();
    const panel = guest.getByRole("region", { name: "Dark mode" });
    await panel.getByLabel("Your name").fill("Maya");
    await panel.getByLabel("Comment", { exact: true }).fill("<img src=x onerror=alert(1)> would use this daily");
    await panel.getByRole("button", { name: "Post comment" }).click();
    await expect(panel.getByText("<img src=x onerror=alert(1)> would use this daily")).toBeVisible();
    await expect(guest.getByRole("button", { name: "1 comment", exact: true })).toBeVisible();
  });

  await test.step("the team answers, by name and without an email", async () => {
    await page.goto(`/projects/${projectId}/features/${featureId}`);
    await expect(page.getByText("would use this daily")).toBeVisible();
    await page.getByRole("button", { name: "Reply" }).click();
    await page.getByLabel("Public team reply").fill(`Shipping soon, says @${email}`);
    await page.getByRole("button", { name: "Post reply" }).click();
    await expect(page.getByText("Shipping soon, says @Ada Lovelace")).toBeVisible();
    await shot(page, "5-team-reply");

    await guest.reload();
    await guest.getByRole("button", { name: "2 comments" }).click();
    const panel = guest.getByRole("region", { name: "Dark mode" });
    await expect(panel.getByText("Shipping soon, says @Ada Lovelace")).toBeVisible();
    await expect(guest.getByText(email)).toHaveCount(0);
    await shot(guest, "6-comments-desktop");
  });

  await test.step("on a phone, comments open over the page", async () => {
    await guest.setViewportSize({ width: 390, height: 844 });
    await guest.reload();
    const trigger = guest.getByRole("button", { name: "2 comments" });
    await trigger.click();
    const dialog = guest.getByRole("dialog", { name: "Dark mode" });
    await expect(dialog.getByRole("button", { name: "Close feature details" })).toBeFocused();
    await expect(dialog.getByText("would use this daily")).toBeInViewport();
    await shot(guest, "7-comments-phone");
    await guest.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  await test.step("an admin takes the thread down, and turning comments off hides them", async () => {
    await page.getByRole("button", { name: "Delete comment by Maya" }).click();
    await expect(page.getByText("would use this daily")).toHaveCount(0);
    await guest.reload();
    await expect(guest.getByRole("button", { name: "0 comments" })).toBeVisible();

    const off = await page.request.patch(`${API_URL}/api/projects/${projectId}`, {
      data: { portalAllowSubmissions: false, portalAllowComments: false },
    });
    expect(off.status()).toBe(200);
    await guest.reload();
    await expect(guest.getByRole("heading", { name: "Dark mode" })).toBeVisible();
    await expect(guest.getByRole("button", { name: "0 comments" })).toHaveCount(0);
    for (const [path, body] of [
      ["submissions", { title: "Too late" }],
      [`features/${featureId}/comments`, { guestName: "Maya", body: "Too late" }],
    ] as const) {
      const refused = await guest.request.post(`${API_URL}/api/portal/${SLUG}/${path}`, { data: body });
      expect(refused.status()).toBe(403);
    }
  });

  await visitor.close();
  await ada.context.close();
});
