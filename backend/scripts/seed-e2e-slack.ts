import { seedProject } from "./seed-e2e-project.ts";

// Seeds the Slack e2e test (e2e/tests/slack.spec.ts): one Account owning a
// Team with an empty project.

seedProject({ email: "ada.slack@acme.test", name: "Ada Lovelace", team: "Northwind", project: "Northwind app" });
