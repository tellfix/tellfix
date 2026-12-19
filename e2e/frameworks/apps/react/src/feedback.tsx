import { Tellfix } from "@tellfix/web/react";

const user = { id: "u-1", email: "ana@react.example", name: "Ana Lima" };

export function Feedback() {
  return <Tellfix projectKey="pk_your_project_key" endpoint="https://app.tellfix.app/ingest" identity={user} />;
}
