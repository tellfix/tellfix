import { init } from "@tellfix/web";

export default defineNuxtPlugin(() => {
  const tellfix = init({ projectKey: "pk_your_project_key", endpoint: "https://app.tellfix.app/ingest" });
  const user = useCurrentUser();
  watch(
    user,
    (u) => {
      tellfix.identify(u ? { id: u.id, email: u.email, name: u.name } : null);
    },
    { immediate: true },
  );
  return { provide: { tellfix } };
});
