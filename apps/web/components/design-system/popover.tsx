"use client";

import { Popover as PopoverPrimitive } from "radix-ui";
import { cn } from "cn";

/**
 * Radix Popover, from the existing `radix-ui` dependency: the trigger says it has a dialog and whether it's open, Esc and an
 * outside click close it, and focus goes back to the trigger. The content is a dialog named by `label`.
 */
export function Popover({ trigger, label, children, open, onOpenChange, onCloseAutoFocus, align = "end", side = "bottom", sideOffset = 6, className }: { trigger: React.ReactElement; label: string; children: React.ReactNode; open?: boolean; onOpenChange?: (open: boolean) => void; /** Runs as the popover closes, just before focus goes back to the trigger. */ onCloseAutoFocus?: (event: Event) => void; align?: "start" | "center" | "end"; side?: "top" | "right" | "bottom" | "left"; sideOffset?: number; className?: string }) {
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <PopoverPrimitive.Trigger asChild>{trigger}</PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          role="dialog"
          aria-label={label}
          align={align}
          side={side}
          sideOffset={sideOffset}
          onCloseAutoFocus={onCloseAutoFocus}
          collisionPadding={16}
          data-slot="popover"
          className={cn("z-50 w-[min(380px,calc(100vw-32px))] rounded-[11px] border border-border bg-popover p-4 text-popover-foreground shadow-raised outline-none", className)}
        >
          {children}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

/** Closes the popover it's inside, for a "Cancel" or "Done" inside it. Focus returns to the trigger. */
export const PopoverClose = PopoverPrimitive.Close;
