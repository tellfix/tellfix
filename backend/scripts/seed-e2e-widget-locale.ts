import { seedProject } from "./seed-e2e-project.ts";

// Seeds the widget language e2e test (e2e/tests/widget-locale.spec.ts) into the
// database reset-e2e-db.ts just recreated. Run once per e2e run, after the reset.
seedProject({ email: "ada.locale@acme.test", name: "Ada Lovelace", team: "Acme", project: "Acme Boutique" });
