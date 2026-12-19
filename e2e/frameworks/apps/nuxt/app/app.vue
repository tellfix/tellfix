<script setup lang="ts">
const nuxtApp = useNuxtApp();
</script>

<template>
  <main>
    <h1>Nuxt</h1>
    <button @click="nuxtApp.$tellfix.open()">Report a bug</button>
  </main>
</template>
