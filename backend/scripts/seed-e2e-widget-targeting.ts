import { seedProject } from "./seed-e2e-project.ts";

// Seeds the widget targeting e2e test (e2e/tests/widget-targeting.spec.ts):
// one Account owning a Team with an empty project.

seedProject({ email: "ada.targeting@acme.test", name: "Ada Lovelace", team: "Acme Shop", project: "Shop site" });
