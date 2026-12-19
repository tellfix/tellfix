import type { Emailer, EmailMessage } from "./types.ts";

/** A named address, as the binding takes it: both fields are required. */
interface CloudflareEmailAddress {
  email: string;
  name: string;
}

/**
 * The part of a Worker's `send_email` binding this driver uses (Cloudflare
 * Email Sending): `send()` with a plain message, no MIME. Structural, so the
 * backend needs no Workers types to compile.
 */
export interface SendEmailBinding {
  send(message: {
    from: string | CloudflareEmailAddress;
    to: string;
    subject: string;
    html: string;
    text: string;
    replyTo?: string;
  }): Promise<{ messageId: string }>;
}

export interface CloudflareEmailOptions {
  /** An address on a domain onboarded to Email Sending, e.g. "Tellfix <hello@tellfix.app>". */
  from: string;
}

// "Name <addr>" becomes { name, email }: the binding wants a display name as
// its own field. A bare address is passed through as it is. Split by hand: a
// single regex for this backtracks quadratically on a long run of spaces.
export function parseAddress(from: string): string | CloudflareEmailAddress {
  const trimmed = from.trim();
  const open = trimmed.lastIndexOf("<");
  if (open === -1 || !trimmed.endsWith(">")) return trimmed;
  const email = trimmed.slice(open + 1, -1);
  const rawName = trimmed.slice(0, open).trim();
  // One address with no spaces or brackets, after a name on one line.
  if (!email || /[<>\s]/.test(email) || /[\n\r\u2028\u2029]/.test(rawName)) return trimmed;
  const name = rawName.replace(/^"(.*)"$/, "$1");
  return name ? { email, name } : email;
}

/**
 * The Workers entry's emailer: Cloudflare's for EMAIL_DRIVER=cloudflare, or
 * undefined for any other driver (the env-built one applies). A missing
 * binding fails each send, not the Worker, so /ingest and the rest stay up.
 */
export function workersEmailer(
  driver: string,
  binding: SendEmailBinding | undefined,
  from: string,
): Emailer | undefined {
  if (driver !== "cloudflare") return undefined;
  if (!binding) {
    const missing = new Error("EMAIL_DRIVER=cloudflare needs the EMAIL send_email binding in wrangler.jsonc");
    return { send: () => Promise.reject(missing) };
  }
  return new CloudflareEmailer(binding, { from });
}

// Prod driver on Cloudflare Workers: sends through the Worker's `send_email`
// binding. Throws on a send error, like ResendEmailer, so the route can record
// delivery status.
export class CloudflareEmailer implements Emailer {
  private readonly binding: SendEmailBinding;
  private readonly from: string | CloudflareEmailAddress;

  constructor(binding: SendEmailBinding, options: CloudflareEmailOptions) {
    this.binding = binding;
    this.from = parseAddress(options.from);
  }

  async send(msg: EmailMessage): Promise<{ id: string | null }> {
    const { messageId } = await this.binding.send({
      from: this.from,
      to: msg.to,
      subject: msg.subject,
      html: msg.html,
      text: msg.text,
      ...(msg.replyTo ? { replyTo: msg.replyTo } : {}),
    });
    return { id: messageId };
  }
}
