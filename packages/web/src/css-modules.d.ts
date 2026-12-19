// The widget is consumed from source inside the monorepo, and its stylesheet
// arrives as `import css from "../index.css?inline"` (Vite inlines the file's
// contents as a string). Declared here so this package typechecks through it.
declare module "*.css?inline" {
  const css: string;
  export default css;
}
