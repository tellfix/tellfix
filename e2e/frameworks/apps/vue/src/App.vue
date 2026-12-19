<script setup lang="ts">
import { tellfix } from "./tellfix";
</script>

<template>
  <main>
    <h1>Vue</h1>
    <button @click="tellfix.open()">Report a bug</button>
  </main>
</template>
