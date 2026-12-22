import { useSession } from "@hono/auth-js/react";
import { CreditCard, EllipsisVertical, KeyRound, LifeBuoy, LogOut } from "lucide-react";
import { Link } from "react-router";

import { logout } from "../lib/logout";
import { useModules } from "../lib/modules";
import { preloadPage } from "../lib/route-preload";
import { SUPPORT_URL } from "../lib/support";
import { cn, userInitial } from "../lib/utils";
import { ShortcutModeRadioItems } from "./ShortcutModeMenu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";

function Avatar({ image, initial, className }: { image?: string | null; initial: string; className?: string }) {
  if (image) {
    return (
      <img
        src={image}
        alt=""
        referrerPolicy="no-referrer"
        className={cn("shrink-0 rounded-lg object-cover", className)}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center rounded-lg bg-interactive-hover text-sm text-emphasis",
        className,
      )}
    >
      {initial}
    </span>
  );
}

/** Sidebar footer (default) or compact mobile header avatar menu. */
export function UserMenu({ compact = false }: { compact?: boolean }) {
  const { data: session } = useSession();
  const user = session?.user;
  const name = user?.name ?? user?.email ?? "";
  const initial = userInitial(user?.name, user?.email);
  const { has } = useModules();

  const hasVisibleName = !compact && Boolean(name);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={hasVisibleName ? undefined : "Account menu"}
        className={
          compact
            ? "grid size-8 shrink-0 place-items-center overflow-hidden rounded-lg border border-interactive focus-ring hover:bg-interactive-hover data-[state=open]:bg-interactive-hover"
            : "flex w-full items-center gap-2.5 rounded-lg p-2 text-left focus-ring hover:bg-interactive-hover data-[state=open]:bg-interactive-hover"
        }
      >
        {compact ? (
          // no fill of its own, so the trigger's hover and open fill show through
          <Avatar image={user?.image} initial={initial} className="size-full rounded-none bg-transparent" />
        ) : (
          <>
            <Avatar image={user?.image} initial={initial} className="size-8" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm text-emphasis" title={name}>
                {name}
              </span>
              {user?.email && user.name && (
                <span className="block truncate text-xs text-muted" title={user.email}>
                  {user.email}
                </span>
              )}
              {hasVisibleName && <span className="sr-only"> (Account menu)</span>}
            </span>
            <EllipsisVertical aria-hidden className="h-4 w-4 shrink-0 text-muted" />
          </>
        )}
      </DropdownMenuTrigger>
      {/* sidebar footer has 8px padding, so 16px from the trigger = 8px of
          visible air between the sidebar and the menu */}
      <DropdownMenuContent side={compact ? "bottom" : "right"} align="end" sideOffset={compact ? 8 : 16}>
        <DropdownMenuLabel className="flex items-center gap-2.5">
          <Avatar image={user?.image} initial={initial} className="size-8" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm" title={name}>
              {name}
            </span>
            {user?.email && user.name && (
              <span className="block truncate text-xs font-normal text-muted" title={user.email}>
                {user.email}
              </span>
            )}
          </span>
        </DropdownMenuLabel>
        {has("tokens") && (
          <DropdownMenuItem asChild className="mt-1">
            <Link
              to="/account/tokens"
              onPointerEnter={() => void preloadPage("Tokens")}
              onFocus={() => void preloadPage("Tokens")}
            >
              <KeyRound />
              API tokens
            </Link>
          </DropdownMenuItem>
        )}
        {has("billing") && (
          <DropdownMenuItem asChild className={has("tokens") ? undefined : "mt-1"}>
            <Link
              to="/billing"
              onPointerEnter={() => void preloadPage("Billing")}
              onFocus={() => void preloadPage("Billing")}
            >
              <CreditCard />
              Billing
            </Link>
          </DropdownMenuItem>
        )}
        {SUPPORT_URL && (
          <DropdownMenuItem asChild className={has("tokens") || has("billing") ? undefined : "mt-1"}>
            <a href={SUPPORT_URL} target="_blank" rel="noreferrer">
              <LifeBuoy />
              Help &amp; support
            </a>
          </DropdownMenuItem>
        )}
        <ShortcutModeRadioItems className="mt-2" />
        <DropdownMenuItem className="mt-2" onSelect={() => void logout()}>
          <LogOut />
          Log out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
