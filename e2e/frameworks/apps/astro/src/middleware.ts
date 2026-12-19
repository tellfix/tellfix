import { defineMiddleware } from "astro:middleware";

/** Stands in for the app's own session lookup. */
export const onRequest = defineMiddleware((context, next) => {
  context.locals.user = { id: "u-1", email: "ana@astro.example", name: "Ana Lima" };
  return next();
});
