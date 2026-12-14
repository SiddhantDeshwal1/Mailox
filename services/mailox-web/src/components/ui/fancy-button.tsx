"use client";

import * as React from "react";
import { Button as BaseButton } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const fancyButtonVariants = cva(
  "relative inline-flex shrink-0 items-center justify-center gap-2 rounded-full font-medium whitespace-nowrap transition-liquid outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 active:scale-[0.98] [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground shadow-sm hover:bg-accent-hover hover:shadow-md",
        soft: "bg-accent-surface text-accent hover:bg-accent-surface/80",
        outline:
          "border border-border bg-card text-foreground shadow-xs hover:bg-raised",
      },
      size: {
        default: "h-10 px-5 text-sm [&_svg]:size-4",
        sm: "h-8 px-4 text-xs [&_svg]:size-3.5",
        lg: "h-11 px-6 text-sm [&_svg]:size-4",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

export type FancyButtonProps = React.ComponentProps<typeof BaseButton> &
  VariantProps<typeof fancyButtonVariants>;

export function FancyButton({
  className,
  variant = "default",
  size = "default",
  type = "button",
  ...props
}: FancyButtonProps) {
  return (
    <BaseButton
      data-slot="fancy-button"
      type={type}
      className={cn(fancyButtonVariants({ variant, size, className }))}
      {...props}
    />
  );
}
