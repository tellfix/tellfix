import { seedProject } from "./seed-e2e-project.ts";

// Seeds the Zendesk e2e test (e2e/tests/zendesk.spec.ts): one Account
// owning a Team with an empty project.

seedProject({ email: "grace.zd@acme.test", name: "Grace Hopper", team: "Hooli", project: "Hooli app" });
