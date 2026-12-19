import { createApp, ref, watch } from "vue";
import App from "./App.vue";
import { tellfix } from "./tellfix";

createApp(App).mount("#app");

/** Stands in for the app's own auth store. */
const user = ref<{ id: string; email: string; name: string } | null>({
  id: "u-1",
  email: "ana@vue.example",
  name: "Ana Lima",
});

watch(
  user,
  (u) => {
    tellfix.identify(u ? { id: u.id, email: u.email, name: u.name } : null);
  },
  { immediate: true },
);
