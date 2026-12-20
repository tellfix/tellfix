import { seedProject } from "./seed-e2e-project.ts";

// Seeds the Wrike e2e test (e2e/tests/wrike.spec.ts): one Account owning a
// Team with an empty project.

seedProject({ email: "dorothy.wr@acme.test", name: "Dorothy Vaughan", team: "Hooli", project: "Hooli app" });
