// The one Node API core's tests use: early.test.ts runs the <head> snippet as
// a page would, as a classic script in this window. Core is browser code, so
// its types leave the rest of Node out.
declare module "node:vm" {
  export function runInThisContext(code: string): unknown;
}
