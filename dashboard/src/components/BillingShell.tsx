import type { ReactNode } from "react";
import { Link } from "react-router";

import { logout } from "../lib/logout";
import { SkipLink } from "./SkipLink";
import { Wordmark } from "./Wordmark";

export function BillingShell({
  email,
  showProjects = false,
  children,
}: {
  email: string | null;
  showProjects?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <SkipLink />
      <header>
        <nav
          aria-label="Account"
          className="mx-auto flex h-14 w-full max-w-3xl items-center justify-between gap-4 px-4 sm:px-6"
        >
          <Wordmark link={showProjects} />
          <div className="flex min-w-0 items-center gap-4 sm:gap-6">
            {email && (
              <span className="truncate text-xs text-muted sm:text-sm" title={email}>
                {email}
              </span>
            )}
            {showProjects && (
              <Link to="/" className="shrink-0 text-sm text-muted hover:text-emphasis">
                Projects
              </Link>
            )}
            <button
              type="button"
              onClick={() => void logout()}
              className="shrink-0 rounded-sm text-sm text-muted focus-ring hover:text-emphasis"
            >
              Log out
            </button>
          </div>
        </nav>
      </header>
      {children}
    </div>
  );
}
