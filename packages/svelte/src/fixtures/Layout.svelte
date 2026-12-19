<script lang="ts">
  // A root layout: it starts the widget with the user and fields in its own
  // state, and hands the test the setters for them.
  import type { Identity, ReportField } from "@tellfix/core";
  import type { SvelteBindings } from "../index.ts";

  type State = { user: Identity | null; fields: ReportField[] };
  let { bindings, initial, expose }: {
    bindings: SvelteBindings<{ projectKey: string; identity?: Identity; fields?: ReportField[] }, string>;
    initial: State;
    expose: (set: (next: Partial<State>) => void) => void;
  } = $props();

  let user = $state(initial.user);
  let fields = $state(initial.fields);
  expose((next) => {
    if ("user" in next) user = next.user ?? null;
    if (next.fields) fields = next.fields;
  });

  bindings.initTellfix({ projectKey: "pk_1", identity: () => user, fields: () => fields });
</script>
