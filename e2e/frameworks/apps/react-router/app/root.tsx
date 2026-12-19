import { Links, Meta, Outlet, Scripts, ScrollRestoration } from "react-router";
import { Tellfix } from "@tellfix/web/react";
import type { Route } from "./+types/root";

/** Stands in for the app's own session lookup. */
async function getUser(_request: Request) {
  return { id: "u-1", email: "ana@react-router.example", name: "Ana Lima" };
}

export async function loader({ request }: Route.LoaderArgs) {
  return { user: await getUser(request) };
}

export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>React Router</title>
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App({ loaderData }: Route.ComponentProps) {
  return (
    <>
      <Outlet />
      <Tellfix
        projectKey="pk_your_project_key"
        endpoint="https://app.tellfix.app/ingest"
        identity={loaderData.user ?? undefined}
      />
    </>
  );
}
