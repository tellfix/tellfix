<script setup lang="ts">
import { ref } from "vue";
import { Tellfix, useTellfix } from "@tellfix/web/vue";

/** Stands in for the app's own auth store. */
const user = ref<{ id: string; email: string; name: string } | null>({
  id: "u-1",
  email: "ana@vue.example",
  name: "Ana Lima",
});

const tellfix = useTellfix();
</script>

<template>
  <main>
    <h1>Vue</h1>
    <button @click="tellfix.open()">Report a bug</button>
  </main>
  <Tellfix
    project-key="pk_your_project_key"
    endpoint="https://app.tellfix.app/ingest"
    :identity="user ? { id: user.id, email: user.email, name: user.name } : undefined"
  />
</template>
