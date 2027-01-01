import { seedProject } from "./seed-e2e-project.ts";

// Seeds the widget form fields e2e test (e2e/tests/widget-form-fields.spec.ts):
// one Account owning a Team with an empty project.

seedProject({ email: "ada.fields@acme.test", name: "Ada Lovelace", team: "Fields Co", project: "Fields app" });
