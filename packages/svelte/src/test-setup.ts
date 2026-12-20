// Compiles the tests' .svelte fixtures as they are imported, as a Svelte app's
// bundler would. The package itself ships none.
import { plugin } from "bun";
import { compile } from "svelte/compiler";

plugin({
  name: "svelte",
  setup(build) {
    build.onLoad({ filter: /\.svelte$/ }, async ({ path }) => {
      const { js } = compile(await Bun.file(path).text(), { filename: path, generate: "client" });
      return { contents: js.code, loader: "js" };
    });
  },
});
