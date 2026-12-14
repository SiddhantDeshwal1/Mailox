"use client";

import * as React from "react";
import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

export type CheckboxProps = React.ComponentProps<typeof BaseCheckbox.Root>;

export function Checkbox({ className, ...props }: CheckboxProps) {
  return (
    <BaseCheckbox.Root
      data-slot="checkbox"
      className={cn(
        "border-input bg-card text-primary-foreground peer transition-liquid focus-visible:ring-ring/50 focus-visible:ring-offset-background data-[checked]:border-primary data-[checked]:bg-primary aria-invalid:border-destructive flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[4px] border shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-offset-1 data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50",
        className
      )}
      {...props}
    >
      <BaseCheckbox.Indicator
        data-slot="checkbox-indicator"
        className="flex items-center justify-center text-current"
      >
        <Check className="size-3" strokeWidth={2.5} />
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  );
}
