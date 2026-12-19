import { env } from "../env.ts";
import { ConsoleEmailer } from "./console.ts";
import { ResendEmailer } from "./resend.ts";
import type { Emailer } from "./types.ts";

// "cloudflare" (Email Sending) needs a Worker binding, so src/worker.ts
// builds that one itself (workersEmailer).

let instance: Emailer | null = null;

// The env-built app's emailer, chosen by EMAIL_DRIVER (mirrors getStorage()).
// Unknown driver values fall back to console rather than crashing the process
// on a typo.
export function getEmailer(): Emailer {
  if (!instance && env.EMAIL_DRIVER === "cloudflare") {
    // Reached only off Workers: say so instead of quietly logging sign-in links.
    throw new Error("EMAIL_DRIVER=cloudflare works only on the Cloudflare Workers entry (src/worker.ts)");
  }
  instance ??=
    env.EMAIL_DRIVER === "resend"
      ? new ResendEmailer({ apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM })
      : new ConsoleEmailer();
  return instance;
}
