import { createApp, createDailyJob, createRetryJob } from "./create-app.ts";
import { fromEnv } from "./from-env.ts";

/** What the environment configures (`src/env.ts`): the parts the app is built
 *  from, which the entries' scheduled work (retention, retries) also uses. */
export const deps = fromEnv();

/** The backend as the environment configures it: what the Node server and
 *  Azure Functions entries serve. */
export const app = createApp(deps);

/** The retry job over the same settings (integrations/retry.ts). */
export const retryDeliveries = createRetryJob(deps);

/** The daily integration upkeep over the same settings (src/jobs.ts). */
export const dailyJobs = createDailyJob(deps);
