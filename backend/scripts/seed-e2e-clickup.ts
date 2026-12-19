import { seedProject } from "./seed-e2e-project.ts";

// Seeds the ClickUp e2e test (e2e/tests/clickup.spec.ts): one Account
// owning a Team with an empty project.

seedProject({ email: "grace.cu@acme.test", name: "Grace Hopper", team: "Hooli", project: "Hooli app" });
