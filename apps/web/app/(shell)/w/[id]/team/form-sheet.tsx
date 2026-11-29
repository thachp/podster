"use client";

import { useState, type ReactNode, type RefObject } from "react";
import { cn } from "cn";
import { Button } from "@/components/design-system/button";
import { SHEET_WIDTHS } from "@/components/sheet/target-sheet";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { CommandNotice, useCommands, type Send } from "./commands";
import { MOBILE_TARGET } from "./field";

export type FormSheetApi = { send: Send; noticeRef: RefObject<HTMLDivElement | null> };

/**
 * Team keeps its forms off the page, as the demo does, and opens each from a button. The Sheet has its own commands and its
 * own notice, so the server's answer shows where the person is, and a modal Sheet never moves focus to the page behind it.
 * Closing it throws away what was typed and anything it showed, as Cancel does elsewhere; a stray click outside doesn't.
 */
export function FormSheet({ label, title, description, policyVersion, describedBy, children }: { label: string; title: string; description?: string; policyVersion: number | null; describedBy?: string; children: (api: FormSheetApi) => ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button kind="plain" size="sm" className={MOBILE_TARGET} aria-describedby={describedBy}>
          {label}
        </Button>
      </SheetTrigger>
      <SheetContent side="right" className={cn("w-full overflow-y-auto", SHEET_WIDTHS.default)} onInteractOutside={(event) => event.preventDefault()}>
        <SheetHeader>
          <SheetTitle className="pr-8">{title}</SheetTitle>
          {description ? <SheetDescription>{description}</SheetDescription> : <SheetDescription className="sr-only">{title}</SheetDescription>}
        </SheetHeader>
        <div className="flex-1 space-y-4 px-4 pb-4">{open ? <FormSheetBody policyVersion={policyVersion}>{children}</FormSheetBody> : null}</div>
      </SheetContent>
    </Sheet>
  );
}

function FormSheetBody({ policyVersion, children }: { policyVersion: number | null; children: (api: FormSheetApi) => ReactNode }) {
  const commands = useCommands(policyVersion);
  return (
    <>
      <CommandNotice commands={commands} />
      {children({ send: commands.send, noticeRef: commands.noticeRef })}
    </>
  );
}
