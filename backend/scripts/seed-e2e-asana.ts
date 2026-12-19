import { seedProject } from "./seed-e2e-project.ts";

// Seeds the Asana e2e test (e2e/tests/asana.spec.ts): one Account owning a
// Team with an empty project.

seedProject({ email: "dorothy.as@acme.test", name: "Dorothy Vaughan", team: "Hooli", project: "Hooli app" });
