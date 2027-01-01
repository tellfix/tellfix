import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, join } from "node:path";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { API_URL } from "../env.ts";
import { person, signIn } from "./people.ts";
import { seed } from "./seed.ts";

// The widget's language end to end: an admin picks one and rewrites a few
// words in Settings, and the script tag's widget, as built, speaks it from
// its button to the thank-you. The page or the visitor's browser can choose too.

const DIST = join(import.meta.dirname, "../../widget/dist");

let shop: Server;
let shopUrl = "";

// The shop: serves the built widget, and a page with whatever tag it is asked for.
test.beforeAll(async () => {
  shop = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://shop.test");
    const file = basename(url.pathname);
    if (file.endsWith(".js")) {
      readFile(join(DIST, file)).then(
        (body) => res.setHeader("content-type", "text/javascript").end(body),
        () => res.writeHead(404).end(),
      );
      return;
    }
    const { key = "", lang = "", locale } = Object.fromEntries(url.searchParams);
    res
      .setHeader("content-type", "text/html; charset=utf-8")
      .end(`<!doctype html><html lang="${lang}"><title>Boutique</title><h1>Boutique</h1><button>Payer</button>
        <script src="/widget.js" data-project="${key}" data-endpoint="${API_URL}/ingest"
          ${locale ? `data-locale="${locale}"` : ""}></script>`);
  });
  await new Promise<void>((done) => shop.listen(0, "localhost", done));
  shopUrl = `http://localhost:${(shop.address() as AddressInfo).port}`;
});

test.afterAll(() => shop.close());

/** A visitor on the shop's page: `browserLocale` is theirs, the rest is the page's. */
async function visit(
  browser: Browser,
  key: string,
  { browserLocale = "en-US", ...page }: { browserLocale?: string; lang?: string; locale?: string } = {},
) {
  const context = await browser.newContext({ locale: browserLocale, storageState: { cookies: [], origins: [] } });
  const guest = await context.newPage();
  await guest.goto(`${shopUrl}/?${new URLSearchParams({ key, ...page })}`);
  return guest;
}

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("the widget speaks the language and words the project chose", async ({ browser }, testInfo) => {
  const { projectId, projectKey, email } = seed("seed-e2e-widget-locale.ts");
  const ada = await person(browser, testInfo, "Ada", email);
  const { page } = ada;
  const section = page.locator("section", { hasText: "Widget language & copy" });
  const shot = (of: Page, name: string) => of.screenshot({ path: testInfo.outputPath(`${name}.png`) });

  await test.step("English until an admin says otherwise", async () => {
    const guest = await visit(browser, projectKey, { browserLocale: "fr-FR" });
    await expect(button(guest, "Send feedback")).toBeVisible();
  });

  await test.step("the admin picks French and rewrites two labels", async () => {
    await signIn(ada);
    await page.goto(`/projects/${projectId}/settings`);
    await section.getByRole("combobox", { name: "Language" }).click();
    await page.getByRole("option", { name: "Français (fr)" }).click();
    await section.getByLabel("Panel title").fill("Un souci ?");
    await section.getByLabel("Submit button").fill("Envoyer au support");
    await expect(section.getByLabel("Widget preview")).toContainText("Capture d'écran");
    await section.getByRole("button", { name: "Save language & copy" }).click();
    await expect(section.getByRole("button", { name: "Saved" })).toBeVisible();
    await page.reload();
    await expect(section.getByRole("combobox", { name: "Language" })).toContainText("Français");
    await expect(section.getByLabel("Panel title")).toHaveValue("Un souci ?");
    await section.scrollIntoViewIfNeeded();
    await shot(page, "1-settings");
  });

  await test.step("a visitor sends a screenshot, all in French", async () => {
    const guest = await visit(browser, projectKey);
    await button(guest, "Un souci ?").click();
    await expect(guest.getByText("Annotez la page, puis expliquez")).toBeVisible();
    await shot(guest, "2-chooser");
    await guest.getByRole("button", { name: /^Capture d'écran/ }).click();
    await expect(guest.getByText("Ceci est une capture de la page.")).toBeVisible();
    await guest.mouse.move(80, 60);
    await guest.mouse.down();
    await guest.mouse.move(260, 160, { steps: 4 });
    await guest.mouse.up();
    await expect(guest.getByRole("button", { name: "Rectangle 1" })).toBeAttached();
    await shot(guest, "3-markup");
    await button(guest, "Suivant").click();
    await expect(guest.getByText("Expliquez le problème")).toBeVisible();
    await guest.getByText("Vous préférez écrire ?").click();
    await guest.getByLabel("Décrivez le problème").fill("Le bouton Payer ne marche pas");
    await shot(guest, "4-form");
    await button(guest, "Envoyer au support").click();
    await expect(guest.getByText("Merci ! Retour envoyé.")).toBeVisible();
    await shot(guest, "5-thanks");

    await page.goto(`/projects/${projectId}`);
    await expect(page.getByText("Le bouton Payer ne marche pas").first()).toBeVisible();
  });

  await test.step("so are commenting and recording", async () => {
    const guest = await visit(browser, projectKey);
    await button(guest, "Un souci ?").click();
    await guest.getByRole("button", { name: /^Commenter/ }).click();
    await expect(guest.getByText("Cliquez sur un élément ou sélectionnez du texte pour le commenter.")).toBeVisible();
    await button(guest, "Payer").click();
    await expect(guest.getByRole("dialog", { name: "Commentaire" })).toContainText("Sur « Payer »");
    await expect(guest.getByPlaceholder("Que faudrait-il changer ici ?")).toBeVisible();
    await shot(guest, "6-comment");
    await button(guest, "Choisir un autre élément").click();
    await button(guest, "Arrêter de commenter").click();

    await button(guest, "Un souci ?").click();
    await guest.getByRole("button", { name: /^Enregistrer/ }).click();
    await expect(button(guest, "Suspendre l'enregistrement")).toBeVisible();
    await expect(button(guest, "Utiliser la page")).toBeVisible();
    await shot(guest, "7-recording");
    await button(guest, "Arrêter").click();
    await expect(guest.getByText(/Session enregistrée/)).toBeVisible();
  });

  await test.step("the page's own choice wins, and auto follows the page, then the browser", async () => {
    const japanese = await visit(browser, projectKey, { locale: "ja" });
    await button(japanese, "Un souci ?").click();
    await expect(japanese.getByText("ページに印をつけて説明")).toBeVisible();
    await shot(japanese, "8-page-override");

    const saved = await page.request.patch(`${API_URL}/api/projects/${projectId}`, {
      data: { widgetLocale: "auto", widgetCopy: {} },
    });
    expect(saved.status()).toBe(200);
    await expect(button(await visit(browser, projectKey, { browserLocale: "de-AT" }), "Feedback senden")).toBeVisible();
    await expect(
      button(await visit(browser, projectKey, { browserLocale: "de-AT", lang: "nl" }), "Feedback versturen"),
    ).toBeVisible();
    await expect(button(await visit(browser, projectKey, { browserLocale: "ko-KR" }), "Send feedback")).toBeVisible();
  });
});
