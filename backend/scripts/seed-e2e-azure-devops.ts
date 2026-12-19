import { seedProject } from "./seed-e2e-project.ts";

// Seeds the Azure DevOps e2e test (e2e/tests/azure-devops.spec.ts): one
// Account owning a Team with an empty project.

seedProject({ email: "grace.ado@acme.test", name: "Grace Hopper", team: "Contoso", project: "Contoso app" });
