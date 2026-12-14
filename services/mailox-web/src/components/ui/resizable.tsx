"use client";

import * as React from "react";
import { GripVertical } from "lucide-react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { cn } from "@/lib/utils";

export type ResizablePanelGroupProps = Omit<
  React.ComponentProps<typeof Group>,
  "orientation"
> & {
  orientation?: "horizontal" | "vertical";
  direction?: "horizontal" | "vertical";
};

export function ResizablePanelGroup({
  className,
  orientation,
  direction,
  ...props
}: ResizablePanelGroupProps) {
  const resolvedOrientation = orientation ?? direction ?? "horizontal";

  return (
    <Group
      data-slot="resizable-panel-group"
      orientation={resolvedOrientation}
      className={cn(
        "flex h-full w-full data-[orientation=vertical]:flex-col",
        className
      )}
      {...props}
    />
  );
}

export function ResizablePanel({
  ...props
}: React.ComponentProps<typeof Panel>) {
  return <Panel data-slot="resizable-panel" {...props} />;
}

export type ResizableHandleProps = React.ComponentProps<typeof Separator> & {
  withHandle?: boolean;
};

export function ResizableHandle({
  withHandle,
  className,
  ...props
}: ResizableHandleProps) {
  return (
    <Separator
      data-slot="resizable-handle"
      className={cn(
        "bg-border focus-visible:ring-ring/50 transition-liquid data-[separator=hover]:bg-accent/50 data-[separator=active]:bg-accent relative flex w-px items-center justify-center after:absolute after:inset-y-0 after:left-1/2 after:w-2 after:-translate-x-1/2 focus-visible:ring-1 focus-visible:outline-none data-[orientation=vertical]:h-px data-[orientation=vertical]:w-full data-[orientation=vertical]:after:left-0 data-[orientation=vertical]:after:h-2 data-[orientation=vertical]:after:w-full data-[orientation=vertical]:after:translate-x-0 data-[orientation=vertical]:after:-translate-y-1/2 [&[data-orientation=vertical]>div]:rotate-90",
        className
      )}
      {...props}
    >
      {withHandle ? (
        <div className="bg-card border-border z-10 flex h-5 w-3.5 items-center justify-center rounded-sm border shadow-xs">
          <GripVertical
            className="text-muted-foreground size-2.5"
            strokeWidth={2}
          />
        </div>
      ) : null}
    </Separator>
  );
}
