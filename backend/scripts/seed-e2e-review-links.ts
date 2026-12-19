import { seedProject } from "./seed-e2e-project.ts";

// Seeds the review links e2e test (e2e/tests/review-links.spec.ts): one
// Account owning a Team with an empty project.

seedProject({ email: "ada.review@acme.test", name: "Ada Lovelace", team: "Acme Agency", project: "Client Co site" });
