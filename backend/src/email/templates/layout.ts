// Shared dark-theme HTML wrapper, CTA button, and HTML escaping helpers for
// transactional email templates. Inline styles only (email clients strip
// <style> blocks and external stylesheets).

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export interface EmailLayoutOptions {
  /**
   * Inner HTML for the card:
   * - `"padded"` (default): placed inside a single `<tr><td>` in a `padding:32px` card.
   * - `"rows"`: `<tr>...</tr>` rows placed directly inside an `overflow:hidden` card.
   * Inserted as-is: it must be trusted HTML, with every user-controlled value
   * already passed through `escapeHtml`.
   */
  body: string;
  /** Card layout variant: `"padded"` (default, `padding:32px`) or `"rows"` (`overflow:hidden`). */
  cardVariant?: "padded" | "rows";
  /** Optional muted footer HTML rendered below the card. Inserted as-is, like `body`: escape any user value first. */
  footer?: string;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export interface CtaButtonOptions {
  /** `"compact"` is the smaller button notification emails use (`padding:10px 20px;font-size:14px`). */
  size?: "default" | "compact";
}

/** The white call-to-action button. `href` and `label` are plain text: both are escaped here. */
export function renderCtaButton(href: string, label: string, options: CtaButtonOptions = {}): string {
  const sizeStyle =
    options.size === "compact" ? "padding:10px 20px;font-size:14px;" : "padding:12px 24px;font-size:15px;";
  return `<table role="presentation" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="border-radius:10px;background:#fafafa;">
                      <a href="${escapeHtml(href)}" style="display:inline-block;${sizeStyle}font-weight:600;color:#0a0a0a;text-decoration:none;border-radius:10px;">
                        ${escapeHtml(label)}
                      </a>
                    </td>
                  </tr>
                </table>`;
}

export function renderEmailLayout(options: EmailLayoutOptions): string {
  const { body, cardVariant = "padded", footer } = options;
  const cardStyle = cardVariant === "rows" ? "overflow:hidden;" : "padding:32px;";
  const cardContent =
    cardVariant === "rows"
      ? body
      : `<tr>
              <td>
                ${body}
              </td>
            </tr>`;
  const footerBlock = footer
    ? `
          <p style="max-width:480px;margin:20px auto 0 auto;font-size:12px;line-height:1.5;color:#6b6b6b;">
            ${footer}
          </p>`
    : "";

  return `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#0a0a0a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0a0a0a;padding:40px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#111111;border:1px solid #262626;border-radius:16px;${cardStyle}">
            ${cardContent}
          </table>${footerBlock}
        </td>
      </tr>
    </table>
  </body>
</html>`;
}
