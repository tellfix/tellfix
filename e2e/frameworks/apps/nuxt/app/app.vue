<script setup lang="ts">
import { Tellfix, useTellfix } from "@tellfix/web/vue";

const user = useCurrentUser();
const tellfix = useTellfix();
</script>

<template>
  <main>
    <h1>Nuxt</h1>
    <button @click="tellfix.open()">Report a bug</button>
  </main>
  <Tellfix
    project-key="pk_your_project_key"
    endpoint="https://app.tellfix.app/ingest"
    :identity="user ? { id: user.id, email: user.email, name: user.name } : undefined"
  />
</template>
