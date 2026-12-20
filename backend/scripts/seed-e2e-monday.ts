import { seedProject } from "./seed-e2e-project.ts";

// Seeds the Monday.com e2e test (e2e/tests/monday.spec.ts): one Account owning a
// Team with an empty project.

seedProject({ email: "mary.mo@acme.test", name: "Mary Jackson", team: "Initech", project: "Initech app" });
