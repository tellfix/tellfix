<script lang="ts">
  import { tellfix } from "#lib/tellfix";

  let { data, children } = $props();

  $effect(() => {
    const user = data.user;
    tellfix.identify(user ? { id: user.id, email: user.email, name: user.name } : null);
  });
</script>

{@render children()}
