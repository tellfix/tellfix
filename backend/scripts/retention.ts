import { env } from "../src/env.ts";
import { retentionFromEnv } from "../src/from-env.ts";
import { retentionEnabled, runRetention } from "../src/lib/retention.ts";
import { getStorage } from "../src/storage/index.ts";
import { getStore } from "../src/store/index.ts";

// One retention run now, with the settings in backend/.env (RETENTION_DAYS,
// WEBHOOK_EVENTS_RETENTION_DAYS, RETENTION_DRY_RUN): `pnpm -F @tellfix/backend retention`. `--dry-run` only
// counts, whatever RETENTION_DRY_RUN says. The servers run the same thing daily.

const dryRun = process.argv.includes("--dry-run") || env.RETENTION_DRY_RUN;
const settings = retentionFromEnv();
if (!retentionEnabled(settings)) {
  console.log("RETENTION_DAYS and WEBHOOK_EVENTS_RETENTION_DAYS are both 0, which keeps everything: nothing to do.");
  process.exit(0);
}

runRetention(getStore(), getStorage(), {
  reports: { ...settings.reports, dryRun },
  webhookEvents: { ...settings.webhookEvents, dryRun },
})
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
