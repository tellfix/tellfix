import { seedProject } from "./seed-e2e-project.ts";

// Seeds the frameworks e2e test (e2e/frameworks/frameworks.spec.ts): one
// Account owning a Team with an empty project. Run once per app, named in
// E2E_FRAMEWORK, so each app reports to a project of its own and the apps can
// be tested side by side.

const app = process.env.E2E_FRAMEWORK ?? "";
if (!/^[a-z-]+$/.test(app)) throw new Error("E2E_FRAMEWORK names the app this project is for, such as nextjs");

seedProject({ email: `ada.${app}@acme.test`, name: "Ada Lovelace", team: `Fabrikam ${app}`, project: `${app} app` });
