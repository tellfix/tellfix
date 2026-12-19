// `import text from "./file.md" with { type: "text" }`: Bun's bundler inlines
// the file's contents as a string (standalone.ts).
declare module "*.md" {
  const text: string;
  export default text;
}
