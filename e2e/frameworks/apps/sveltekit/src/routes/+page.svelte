<script lang="ts">
  import { useTellfix } from "@tellfix/web/svelte";

  const tellfix = useTellfix();
</script>

<main>
  <h1>SvelteKit</h1>
  <button onclick={() => tellfix.open()}>Report a bug</button>
</main>
