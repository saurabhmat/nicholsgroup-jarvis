"use client";
// Stock shadcn popover over Radix (T-379, P-11), with the source's slate look and no animation library: it fades in with the portal's own transition classes. Mounted in a portal, so a menu
// is never clipped by the page's scroll areas.
import * as PopoverPrimitive from "@radix-ui/react-popover";
import type { ComponentProps } from "react";
import { cn } from "@nichols/ui";

export function Popover(props: ComponentProps<typeof PopoverPrimitive.Root>) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />;
}

export function PopoverTrigger(props: ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

export function PopoverContent({ className, align = "center", sideOffset = 4, ...props }: ComponentProps<typeof PopoverPrimitive.Content>) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        className={cn("z-50 w-72 rounded-md border border-slate-200 bg-white p-4 text-slate-900 opacity-100 shadow-md outline-hidden transition-opacity duration-150 starting:opacity-0", className)}
        {...props}
      />
    </PopoverPrimitive.Portal>
  );
}
