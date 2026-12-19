import type { ReactNode } from "react";
import { Tellfix } from "@tellfix/web/react";

export const metadata = { title: "Next.js" };

/** Stands in for the app's own session lookup. */
async function getUser() {
  return { id: "u-1", email: "ana@nextjs.example", name: "Ana Lima" };
}

// A server component: <Tellfix /> goes in with no "use client" file of ours.
export default async function RootLayout({ children }: { children: ReactNode }) {
  const user = await getUser();
  return (
    <html lang="en">
      <body>
        {children}
        <Tellfix
          projectKey="pk_your_project_key"
          endpoint="https://app.tellfix.app/ingest"
          identity={user ? { id: user.id, email: user.email, name: user.name } : undefined}
        />
      </body>
    </html>
  );
}
