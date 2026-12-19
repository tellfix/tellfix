import { seedProject } from "./seed-e2e-project.ts";

// Seeds the webhook e2e test (e2e/tests/webhook.spec.ts): one Account owning a
// Team with an empty project.

seedProject({ email: "ada.webhook@acme.test", name: "Ada Lovelace", team: "Contoso", project: "Contoso app" });
