import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm disabled:pointer-events-none aria-disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 focus-ring",
  {
    variants: {
      variant: {
        default:
          "bg-brand text-on-brand shadow-button hover:bg-brand-hover active:bg-brand-hover disabled:inset-ring disabled:inset-ring-(--border-default) disabled:bg-elevated disabled:text-muted disabled:shadow-none aria-disabled:inset-ring aria-disabled:inset-ring-(--border-default) aria-disabled:bg-elevated aria-disabled:text-muted aria-disabled:shadow-none",
        secondary:
          "bg-elevated text-emphasis border border-interactive hover:bg-interactive-hover active:bg-interactive-hover disabled:border-default disabled:bg-elevated disabled:text-muted aria-disabled:border-default aria-disabled:bg-elevated aria-disabled:text-muted",
        ghost:
          "hover:bg-interactive-hover hover:text-emphasis active:bg-interactive-hover disabled:bg-transparent disabled:text-muted disabled:opacity-60 aria-disabled:bg-transparent aria-disabled:text-muted aria-disabled:opacity-60",
        outline:
          "border border-interactive bg-transparent hover:bg-interactive-hover hover:text-emphasis active:bg-interactive-hover disabled:border-default disabled:bg-elevated disabled:text-muted aria-disabled:border-default aria-disabled:bg-elevated aria-disabled:text-muted",
        link: "text-emphasis underline underline-offset-4 hover:opacity-80 active:opacity-80 disabled:text-muted disabled:no-underline aria-disabled:text-muted aria-disabled:no-underline",
      },
      size: {
        default: "h-10 px-4 py-2 has-[>svg]:px-3",
        sm: "h-8 rounded-md gap-1.5 px-3 has-[>svg]:px-2.5",
        lg: "h-11 rounded-lg px-6 has-[>svg]:px-4",
        icon: "size-10",
        "icon-sm": "size-6 min-h-[24px] min-w-[24px]",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot : "button";

  return <Comp data-slot="button" className={cn(buttonVariants({ variant, size, className }))} {...props} />;
}

export { Button };
