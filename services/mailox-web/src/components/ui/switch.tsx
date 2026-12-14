"use client";

import * as React from "react";
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { cn } from "@/lib/utils";

export type SwitchProps = React.ComponentProps<typeof BaseSwitch.Root> & {
  size?: "sm" | "default";
};

export function Switch({ className, size = "default", ...props }: SwitchProps) {
  return (
    <BaseSwitch.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer group/switch transition-liquid focus-visible:ring-ring/50 focus-visible:ring-offset-background data-[checked]:bg-primary data-[unchecked]:bg-input relative inline-flex shrink-0 cursor-pointer items-center rounded-full border border-transparent p-0.5 outline-none focus-visible:ring-2 focus-visible:ring-offset-1 data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 data-[size=default]:h-5 data-[size=default]:w-9 data-[size=sm]:h-4 data-[size=sm]:w-7",
        className
      )}
      {...props}
    >
      <BaseSwitch.Thumb
        data-slot="switch-thumb"
        className="bg-card pointer-events-none block rounded-full shadow-xs ring-0 transition-transform duration-200 ease-out group-data-[size=default]/switch:size-4 group-data-[size=sm]/switch:size-3 data-[checked]:translate-x-4 group-data-[size=sm]/switch:data-[checked]:translate-x-3 data-[unchecked]:translate-x-0"
      />
    </BaseSwitch.Root>
  );
}
