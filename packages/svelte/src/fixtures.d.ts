// The tests' .svelte fixtures, compiled by test-setup.ts.
declare module "*.svelte" {
  import type { Component } from "svelte";
  const component: Component<Record<string, unknown>>;
  export default component;
}
