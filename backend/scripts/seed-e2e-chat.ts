import { seedProject } from "./seed-e2e-project.ts";

// Seeds the Teams and Discord e2e test (e2e/tests/chat.spec.ts): one Account
// owning a Team with an empty project, for the platform CHAT names.

const chat = process.env.CHAT === "discord" ? "discord" : "teams";
seedProject({
  email: `ada.${chat}@acme.test`,
  name: "Ada Lovelace",
  team: chat === "discord" ? "Wingtip" : "Litware",
  project: chat === "discord" ? "Wingtip app" : "Litware app",
});
