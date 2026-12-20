import { seedProject } from "./seed-e2e-project.ts";

// Seeds the Trello e2e test (e2e/tests/trello.spec.ts): one Account owning a
// Team with an empty project.

seedProject({
  email: "katherine.tr@acme.test",
  name: "Katherine Johnson",
  team: "Pied Piper",
  project: "Pied Piper app",
});
