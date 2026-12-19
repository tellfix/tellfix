import { init } from "@tellfix/web";

// On the server init() does nothing and returns a handle that does nothing.
export const tellfix = init({ projectKey: "pk_your_project_key", endpoint: "https://app.tellfix.app/ingest" });
