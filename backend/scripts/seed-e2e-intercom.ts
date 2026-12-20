import { seedProject } from "./seed-e2e-project.ts";

// Seeds the Intercom e2e test (e2e/tests/intercom.spec.ts): one Account
// owning a Team with an empty project.

seedProject({ email: "grace.ic@acme.test", name: "Grace Hopper", team: "Hooli", project: "Hooli app" });
