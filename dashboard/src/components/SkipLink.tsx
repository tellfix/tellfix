import { cn } from "../lib/utils";

/** First focus stop on pages with navigation: reveals on keyboard focus and jumps to `#main-content`. */
export function SkipLink({
  href = "#main-content",
  className,
}: {
  href?: string;
  className?: string;
}) {
  return (
    <a
      href={href}
      className={cn(
        "sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-brand focus:px-3 focus:py-2 focus:text-sm focus:font-bold focus:text-on-brand focus-ring",
        className,
      )}
    >
      Skip to main content
    </a>
  );
}
