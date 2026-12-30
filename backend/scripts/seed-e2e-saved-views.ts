import { seedProject } from "./seed-e2e-project.ts";

// Seeds the saved views e2e test (e2e/tests/saved-views.spec.ts): one Account
// owning a Team with an empty project.

seedProject({ email: "ada.views@acme.test", name: "Ada Lovelace", team: "Acme Views", project: "Views Web" });
