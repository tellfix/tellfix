import { seedProject } from "./seed-e2e-project.ts";

// Seeds the Jira e2e test (e2e/tests/jira.spec.ts): one Account owning a
// Team with an empty project.

seedProject({ email: "ada.jira@acme.test", name: "Ada Lovelace", team: "Northwind", project: "Northwind app" });
