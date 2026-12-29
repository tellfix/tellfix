import { seedProject } from "./seed-e2e-project.ts";

// Seeds the public portal e2e test (e2e/tests/portal.spec.ts) into the database
// reset-e2e-db.ts just recreated. Run once per e2e run, after the reset.
seedProject({ email: "ada.portal@acme.test", name: "Ada Lovelace", team: "Acme", project: "Acme Roadmap" });
