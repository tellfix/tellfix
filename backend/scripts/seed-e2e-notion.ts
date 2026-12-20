import { seedProject } from "./seed-e2e-project.ts";

// Seeds the Notion e2e test (e2e/tests/notion.spec.ts): one Account owning a
// Team with an empty project.

seedProject({ email: "katherine.no@acme.test", name: "Katherine Johnson", team: "Initech", project: "Initech app" });
