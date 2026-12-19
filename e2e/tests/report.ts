import type { APIRequestContext, Page } from "@playwright/test";

import { API_URL } from "../env.ts";

/**
 * Sends a bug report to /ingest the way a host app's widget does: what the
 * End-user typed, the page they were on in `site` (a shop's cart), who they
 * are, a host field, a console error, and a screenshot of `page`. Returns
 * the new report's id.
 */
export async function sendReport(
  request: APIRequestContext,
  page: Page,
  opts: { projectKey: string; text: string; site: string },
): Promise<string> {
  const res = await request.post(`${API_URL}/ingest`, {
    multipart: {
      json: JSON.stringify({
        projectKey: opts.projectKey,
        kind: "bug",
        text: opts.text,
        metadata: {
          url: `https://shop.${opts.site}.example/cart`,
          title: "Your cart",
          viewport: { width: 1440, height: 900 },
          devicePixelRatio: 2,
          userAgent: "Mozilla/5.0 Chrome/130",
          language: "en-US",
          timezone: "Europe/London",
          consoleErrors: ["TypeError: cart.total is undefined"],
          identity: { id: "u-4", name: "Ana Lima", email: `ana@${opts.site}.example` },
          fields: [{ label: "Plan", value: "Business" }],
        },
      }),
      screenshot: { name: "s.png", mimeType: "image/png", buffer: await page.screenshot() },
    },
  });
  if (res.status() !== 201) throw new Error(`/ingest answered ${res.status()}: ${await res.text()}`);
  return ((await res.json()) as { id: string }).id;
}
