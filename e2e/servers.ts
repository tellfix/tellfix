import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { API_URL, BACKEND_LOG, DASHBOARD_PORT, DASHBOARD_URL, backendEnv } from "./env.ts";

// The backend and the dashboard in front of it, as Playwright starts them:
// the two servers both configs boot (playwright.config.ts and
// playwright.frameworks.config.ts).

// Made here rather than in the command, which also has to run under cmd.exe.
// Outside test-results/, which Playwright empties before it starts the servers.
mkdirSync(dirname(BACKEND_LOG), { recursive: true });

export const backendServer = {
  // Logged to a file: the tests read sign-in codes from it.
  command: `pnpm exec tsx scripts/reset-e2e-db.ts && pnpm exec tsx scripts/e2e-backend.ts > "${BACKEND_LOG}" 2>&1`,
  cwd: "../backend",
  url: `${API_URL}/health`,
  env: backendEnv,
  reuseExistingServer: false,
  timeout: 60_000,
};

export const dashboardServer = {
  command: `pnpm exec vite --port ${DASHBOARD_PORT} --strictPort`,
  cwd: "../dashboard",
  url: DASHBOARD_URL,
  env: { VITE_API_URL: API_URL },
  reuseExistingServer: false,
  timeout: 60_000,
};
