import { seedProject } from "./seed-e2e-project.ts";

// Seeds the Basecamp e2e test (e2e/tests/basecamp.spec.ts): one Account
// owning a Team with an empty project.

seedProject({ email: "mary.bc@acme.test", name: "Mary Jackson", team: "Initech", project: "Initech app" });
