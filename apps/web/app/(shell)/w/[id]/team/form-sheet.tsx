"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode, type RefObject } from "react";
import { cn } from "cn";
import { Button } from "@/components/design-system/button";
import { SHEET_WIDTHS } from "@/components/sheet/target-sheet";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { CommandNotice, type Send, type useCommands } from "./commands";
import { MOBILE_TARGET } from "./field";

export type FormSheetApi = { send: Send; noticeRef: RefObject<HTMLDivElement | null> };

type Commands = ReturnType<typeof useCommands>;

/**
 * Team keeps its forms off the page, as the demo does, and opens each from a button. Each Sheet shows its own commands'
 * notice, so the server's answer shows where the person is, and a modal Sheet never moves focus to the page behind it.
 *
 * The commands belong to the caller, which stays mounted, so an attempt whose outcome was unknown survives closing the
 * Sheet: opening it again shows Try again, and sending the same change again reuses its key rather than making a second
 * one. Closing throws away what was typed, as Cancel does elsewhere; a stray click outside doesn't.
 */
export function FormSheet({ label, title, description, commands, children }: { label: string; title: string; description?: string; commands: Commands; children: (api: FormSheetApi) => ReactNode }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) return;
    // A change that went through, or may have, shows on the page behind, such as a new pending invitation.
    if (commands.notice?.kind === "ok" || commands.notice?.kind === "unknown") router.refresh();
    // A success is said once; an unknown outcome stays, with Try again, for the next time the Sheet opens.
    if (commands.notice?.kind === "ok") commands.clear();
  };
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetTrigger asChild>
        <Button kind="plain" size="sm" className={MOBILE_TARGET}>
          {label}
        </Button>
      </SheetTrigger>
      <SheetContent side="right" className={cn("w-full overflow-y-auto", SHEET_WIDTHS.default)} onInteractOutside={(event) => event.preventDefault()}>
        <SheetHeader>
          <SheetTitle className="pr-8">{title}</SheetTitle>
          {description ? <SheetDescription>{description}</SheetDescription> : <SheetDescription className="sr-only">{title}</SheetDescription>}
        </SheetHeader>
        <div className="flex-1 space-y-4 px-4 pb-4">
          {open ? (
            <>
              <CommandNotice commands={commands} />
              {children({ send: commands.send, noticeRef: commands.noticeRef })}
            </>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
