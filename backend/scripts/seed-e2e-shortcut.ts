import { seedProject } from "./seed-e2e-project.ts";

// Seeds the Shortcut e2e test (e2e/tests/shortcut.spec.ts): one Account
// owning a Team with an empty project.

seedProject({ email: "katherine.sc@acme.test", name: "Katherine Johnson", team: "Initech", project: "Initech app" });
