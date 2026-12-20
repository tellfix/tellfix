import { seedProject } from "./seed-e2e-project.ts";

// Seeds the Teamwork e2e test (e2e/tests/teamwork.spec.ts): one Account owning a
// Team with an empty project.

seedProject({ email: "grace.tw@acme.test", name: "Grace Hopper", team: "Initech", project: "Initech app" });
