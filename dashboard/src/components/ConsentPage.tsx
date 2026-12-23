import type { ReactNode } from "react";

import { SkipLink } from "./SkipLink";
import { Wordmark } from "./Wordmark";
import { Button } from "./ui/button";
import { StatusBanner } from "./ui/status-banner";

export function ConsentShell({ children }: { children?: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <SkipLink />
      <header>
        <div className="mx-auto flex h-14 w-full max-w-2xl items-center px-4 sm:px-6">
          <Wordmark />
        </div>
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className="flex flex-1 items-center justify-center px-6 py-16 focus-ring-none"
      >
        <div className="w-full max-w-sm text-center">{children}</div>
      </main>
    </div>
  );
}

export function ConsentMessage({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <>
      <h1 className="text-lg font-bold tracking-tight text-emphasis">{title}</h1>
      <div className="mt-2 text-sm text-muted">{children}</div>
    </>
  );
}

export function ConsentRow({ label, children }: { label: string; children?: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 px-4 py-2.5">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 truncate text-emphasis" title={typeof children === "string" ? children : undefined}>
        {children}
      </dd>
    </div>
  );
}

export function ConsentActions({
  busy,
  error,
  onAnswer,
}: {
  busy: "approve" | "deny" | null;
  error: string | null;
  onAnswer: (decision: "approve" | "deny") => void;
}) {
  return (
    <>
      <div className="mt-6 flex gap-2">
        <Button variant="secondary" className="flex-1" onClick={() => onAnswer("deny")} disabled={busy !== null}>
          {busy === "deny" ? "Denying…" : "Deny"}
        </Button>
        <Button className="flex-1" onClick={() => onAnswer("approve")} disabled={busy !== null}>
          {busy === "approve" ? "Approving…" : "Approve"}
        </Button>
      </div>
      {error && <StatusBanner className="mt-3 text-sm">{error}</StatusBanner>}
    </>
  );
}
