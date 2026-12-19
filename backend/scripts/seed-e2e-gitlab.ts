import { seedProject } from "./seed-e2e-project.ts";

// Seeds the GitLab e2e test (e2e/tests/gitlab.spec.ts): one Account owning a
// Team with an empty project.

seedProject({ email: "ada.gitlab@acme.test", name: "Ada Lovelace", team: "Fabrikam", project: "Fabrikam shop" });
