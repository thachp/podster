"use client";

import { Trash2 } from "lucide-react";
import { useState, type RefObject } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

/**
 * Removing a file from the workroom (issue 843), always behind a confirmation that says what removal does and doesn't do. It's
 * offered only to those the room lets remove files, and Rust decides each one. The dialog stays open until the server answers,
 * so nothing looks removed before it is, and focus then goes to `focusAfter`, which says what happened. `name` is the file's
 * cleaned name, shown as plain text.
 */
export function RemoveFile({ name, disabled, remove, focusAfter }: { name: string; disabled: boolean; remove: () => Promise<unknown>; focusAfter: RefObject<HTMLElement | null> }) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [acted, setActed] = useState(false);
  return (
    <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
      <TooltipProvider>
        <Tooltip>
          <AlertDialogTrigger asChild>
            <TooltipTrigger asChild>
              <Button type="button" variant="ghost" size="icon-sm" className="max-md:size-11" aria-label={`Remove ${name} from the workroom`} disabled={disabled}>
                <Trash2 aria-hidden />
              </Button>
            </TooltipTrigger>
          </AlertDialogTrigger>
          <TooltipContent>Remove from the workroom</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <AlertDialogContent
        onEscapeKeyDown={(event) => pending && event.preventDefault()}
        onCloseAutoFocus={(event) => {
          if (!acted) return;
          event.preventDefault();
          setActed(false);
          focusAfter.current?.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">Remove {name}?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 break-words text-sm text-muted-foreground">
              <p>Its contents are deleted, so nobody, person or agent, can download it through Podster after this, and it's no longer listed with the workroom's files.</p>
              <p>Copies anyone already downloaded aren't recalled. The workroom keeps a record of the file's name and fingerprint and of who removed it. This can't be undone.</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={async (event) => {
              event.preventDefault();
              setPending(true);
              try {
                await remove();
              } finally {
                setPending(false);
                setActed(true);
                setOpen(false);
              }
            }}
          >
            {pending ? "Removing…" : "Remove file"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
