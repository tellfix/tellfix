import type { ComponentPropsWithoutRef } from "react";

export type IconButtonProps = ComponentPropsWithoutRef<"button">;

/** Shared icon-only button enforcing a 24x24 CSS px minimum hit target
 *  (WCAG 2.2 SC 2.5.8 / Technique C42). */
export function IconButton({ type = "button", className, ...props }: IconButtonProps) {
  return (
    <button
      type={type}
      className={`inline-flex min-h-[24px] min-w-[24px] shrink-0 items-center justify-center rounded-md focus-ring${
        className ? ` ${className}` : ""
      }`}
      {...props}
    />
  );
}

export type CompactActionButtonProps = ComponentPropsWithoutRef<"button">;

/** Shared compact text action button enforcing a 24x24 CSS px minimum hit
 *  target (WCAG 2.2 SC 2.5.8 / Technique C42). */
export function CompactActionButton({ type = "button", className, ...props }: CompactActionButtonProps) {
  return (
    <button
      type={type}
      className={`inline-flex min-h-[24px] min-w-[24px] items-center justify-center gap-1.5 rounded-md text-xs focus-ring${
        className ? ` ${className}` : ""
      }`}
      {...props}
    />
  );
}
