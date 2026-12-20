<script lang="ts">
  import { initTellfix } from "@tellfix/web/svelte";

  let { data, children } = $props();

  initTellfix({
    projectKey: "pk_your_project_key",
    endpoint: "https://app.tellfix.app/ingest",
    identity: () => (data.user ? { id: data.user.id, email: data.user.email, name: data.user.name } : null),
  });
</script>

{@render children()}
