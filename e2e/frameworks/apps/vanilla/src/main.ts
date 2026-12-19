import { init } from "@tellfix/web";

const tellfix = init({
  projectKey: "pk_your_project_key",
  endpoint: "https://app.tellfix.app/ingest",
  identity: { id: "u-1", email: "ana@vanilla.example", name: "Ana Lima" },
});

document.querySelector("#report-bug")?.addEventListener("click", () => tellfix.open());
