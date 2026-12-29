import { Resend } from "resend";

import type { Emailer, EmailMessage } from "./types.ts";

export interface ResendOptions {
  apiKey: string;
  /** An address on a Resend-verified domain, e.g. "Tellfix <hello@mail.example.com>". */
  from: string;
}

/** Tries again after Resend's per-second limit turns a send away. */
const RATE_LIMIT_RETRIES = 3;
/** Longest wait before one retry, so a request never hangs on `retry-after`. */
const MAX_RETRY_WAIT_MS = 2_000;

/** The wait Resend asks for in `retry-after` (seconds), or one second. */
function retryWaitMs(headers: Record<string, string> | null): number {
  const seconds = Number(headers?.["retry-after"]);
  return seconds > 0 ? Math.min(seconds * 1000, MAX_RETRY_WAIT_MS) : 1_000;
}

// Prod driver. Throws on a provider error so the route can record delivery status.
export class ResendEmailer implements Emailer {
  private readonly client: Resend;
  private readonly from: string;

  constructor(options: ResendOptions) {
    if (!options.apiKey) {
      throw new Error("EMAIL_DRIVER=resend requires RESEND_API_KEY");
    }
    this.client = new Resend(options.apiKey);
    this.from = options.from;
  }

  async send(msg: EmailMessage): Promise<{ id: string | null }> {
    const email = {
      from: this.from,
      to: msg.to,
      subject: msg.subject,
      html: msg.html,
      text: msg.text,
      ...(msg.replyTo ? { replyTo: msg.replyTo } : {}),
    };
    let { data, error, headers } = await this.client.emails.send(email);
    // Resend counts requests per second across the whole account, and a batch
    // of invites sends several at once. A used-up daily or monthly quota has
    // another name, and waiting does not help it.
    for (let retry = 0; error?.name === "rate_limit_exceeded" && retry < RATE_LIMIT_RETRIES; retry++) {
      const wait = retryWaitMs(headers);
      await new Promise((resolve) => setTimeout(resolve, wait));
      ({ data, error, headers } = await this.client.emails.send(email));
    }
    if (error) throw new Error(`Resend send failed: ${error.message}`);
    return { id: data?.id ?? null };
  }
}
