import * as React from "react";
import { cva } from "class-variance-authority";
import { cn } from "cn";
import { Slot } from "radix-ui";

/**
 * The demo's `.btn`. `ink` is the one primary action in an area. `need` is orange, for the viewer's own decision, and only
 * when the caller passes the server's answer as `needsYou`; without it the button draws as `plain`. `danger` is an outline
 * with orange text, as slice 1 set destructive actions.
 */
const buttonKinds = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-md border font-medium whitespace-nowrap outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-45 aria-disabled:pointer-events-none aria-disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      kind: {
        ink: "border-primary bg-primary text-primary-foreground hover:bg-primary/90",
        plain: "border-border bg-surface text-foreground hover:border-faint",
        ghost: "border-transparent bg-transparent text-muted-foreground hover:bg-sunk hover:text-foreground",
        danger: "border-border bg-surface text-destructive hover:border-faint",
        need: "border-need bg-need text-need-foreground hover:bg-need/90",
      },
      size: { sm: "h-8 px-3 text-sm", default: "h-9 px-3.5 text-sm", lg: "h-[42px] px-[18px] text-[14.5px]" },
    },
    defaultVariants: { kind: "ink", size: "default" },
  },
);

type Common = Omit<React.ComponentProps<"button">, "children"> & { children: React.ReactNode; size?: "sm" | "default" | "lg"; asChild?: boolean };

export type ButtonProps =
  | (Common & { kind?: "ink" | "plain" | "ghost" | "danger"; needsYou?: never })
  /** `needsYou` is the server's answer for this viewer (they're the reviewer, the approval is theirs), never a state name. */
  | (Common & { kind: "need"; needsYou: boolean });

export function Button({ kind = "ink", needsYou, size = "default", asChild = false, className, ...props }: ButtonProps) {
  const drawn = kind === "need" && needsYou !== true ? "plain" : kind;
  const Comp = asChild ? Slot.Root : "button";
  return <Comp data-slot="ds-button" data-kind={drawn} className={cn(buttonKinds({ kind: drawn, size }), className)} {...props} />;
}
