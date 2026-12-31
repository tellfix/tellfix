import type { ReactNode } from "react";
import { Link } from "react-router";

import { SkipLink } from "./SkipLink";
import { LoadError } from "./ui/load-error";
import { Loading } from "./ui/loading";
import { StatusBanner } from "./ui/status-banner";
import { Wordmark } from "./Wordmark";

export function SettingsPage({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="relative min-h-0 flex-1 lg:overflow-y-auto lg:scrollbar-gutter-stable">
      <div className="mx-auto w-full max-w-2xl px-4 py-8 sm:px-6 sm:py-10">
        <h1 className="text-lg font-bold tracking-tight text-emphasis">{title}</h1>
        <p className="mt-1 text-sm text-muted">{subtitle}</p>
        <div className="mt-8">{children}</div>
      </div>
    </div>
  );
}

export function StandaloneSettingsShell({ children }: { children?: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-background lg:h-dvh lg:overflow-hidden">
      <SkipLink />
      <header className="relative shrink-0 lg:overflow-y-auto lg:scrollbar-gutter-stable">
        <div className="mx-auto flex h-14 w-full max-w-2xl items-center justify-between px-4 sm:px-6">
          <Wordmark />
          <Link to="/" className="text-sm text-muted hover:text-emphasis">
            Your projects
          </Link>
        </div>
      </header>
      <main id="main-content" tabIndex={-1} className="flex min-h-0 flex-1 flex-col focus-ring-none">
        {children}
      </main>
    </div>
  );
}

export function SettingsSection({ label, hint, children }: { label: string; hint: ReactNode; children?: ReactNode }) {
  return (
    <section className="mt-10 first:mt-0">
      <h2 className="text-sm font-bold tracking-tight text-emphasis">{label}</h2>
      <p className="mt-1 text-sm text-muted">{hint}</p>
      <div className="mt-4">{children}</div>
    </section>
  );
}

export function SettingsListCard({
  loading,
  error,
  onRetry,
  empty,
  emptyText,
  actionError,
  children,
}: {
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  empty?: boolean;
  emptyText?: string;
  actionError?: string | null;
  children?: ReactNode;
}) {
  return (
    <>
      <div className="rounded-xl bg-elevated">
        {error ? (
          <LoadError variant="inline" compact message={error} onRetry={onRetry} className="px-4 py-3" />
        ) : loading ? (
          <div className="p-4">
            <Loading />
          </div>
        ) : empty && emptyText ? (
          <p className="px-4 py-3 text-sm text-muted">{emptyText}</p>
        ) : (
          <ul>{children}</ul>
        )}
      </div>
      {actionError && <StatusBanner className="mt-2 text-xs">{actionError}</StatusBanner>}
    </>
  );
}
