import type { ComponentProps } from "react";

type IconButtonProps = ComponentProps<"button">;

/** Muted text alone is a shade off the enabled icons (nothing in light), so a
 *  disabled button with no fill of its own dims too. */
const DISABLED_CLASSES =
  "disabled:cursor-not-allowed disabled:opacity-60 disabled:bg-transparent disabled:text-muted disabled:hover:bg-transparent disabled:hover:text-muted disabled:active:bg-transparent disabled:active:text-muted";

function defaultRadius(className?: string): string {
  return className && /\brounded(?:-[\w[\]-]+)?\b/.test(className) ? "" : " rounded-md";
}

/** The pressed fill, unless the caller has its own: two `active:bg-*` classes
 *  would leave the winner to the stylesheet's order, not to the caller. */
function defaultPressed(className?: string): string {
  return className && /(?:^|\s)active:bg-/.test(className) ? "" : " active:bg-interactive-hover";
}

/** Shared icon-only button enforcing a 24x24 CSS px minimum hit target
 *  (WCAG 2.2 SC 2.5.8 / Technique C42). */
export function IconButton({ type = "button", className, ...props }: IconButtonProps) {
  return (
    <button
      type={type}
      className={`inline-flex min-h-[24px] min-w-[24px] pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] shrink-0 items-center justify-center${defaultRadius(
        className,
      )} focus-ring${defaultPressed(className)} ${DISABLED_CLASSES}${className ? ` ${className}` : ""}`}
      {...props}
    />
  );
}

type CompactActionButtonProps = ComponentProps<"button">;

/** Shared compact text action button enforcing a 24x24 CSS px minimum hit
 *  target (WCAG 2.2 SC 2.5.8 / Technique C42). */
export function CompactActionButton({ type = "button", className, ...props }: CompactActionButtonProps) {
  return (
    <button
      type={type}
      className={`inline-flex min-h-[24px] min-w-[24px] pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] items-center justify-center gap-1.5${defaultRadius(
        className,
      )} text-xs focus-ring${defaultPressed(className)} ${DISABLED_CLASSES}${className ? ` ${className}` : ""}`}
      {...props}
    />
  );
}
