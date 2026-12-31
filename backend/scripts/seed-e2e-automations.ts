import { seedProject } from "./seed-e2e-project.ts";

// Seeds the triage rules e2e test (e2e/tests/automations.spec.ts): one Account
// owning a Team with an empty project.

seedProject({ email: "ada.rules@acme.test", name: "Ada Lovelace", team: "Acme Rules", project: "Rules Web" });
