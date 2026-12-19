/** Stands in for the app's own auth composable: a ref to the user, or null. */
export const useCurrentUser = () =>
  useState<{ id: string; email: string; name: string } | null>("user", () => ({ id: "u-1", email: "ana@nuxt.example", name: "Ana Lima" }));
