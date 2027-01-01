import { seedProject } from "./seed-e2e-project.ts";

// Seeds the dashboard pages e2e test (e2e/tests/dashboard-pages.spec.ts): one
// Account owning a Team with an empty project.

seedProject({ email: "ada.pages@acme.test", name: "Ada Lovelace", team: "Acme Pages", project: "Pages Web" });
