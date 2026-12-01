"use client";

import { useState, type ReactNode, type RefObject } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { MOBILE_TARGET } from "./field";

type Confirmation = { title: ReactNode; description: ReactNode; confirm: string; destructive?: boolean; action: () => Promise<unknown>; focusAfter: RefObject<HTMLElement | null> };

/**
 * A consequence, confirmed. It stays open until the server answers, so nothing looks done before it is. The result may
 * remove the control that opened it, so focus goes to `focusAfter`, which should say what happened.
 */
export function ConfirmAction({ label, describedBy, variant = "outline", disabled = false, ...confirmation }: Confirmation & { label: string; describedBy?: string; variant?: "outline" | "destructive" | "ghost"; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <ConfirmDialog open={open} onOpenChange={setOpen} {...confirmation}>
      <AlertDialogTrigger asChild>
        <Button type="button" size="sm" variant={variant} disabled={disabled} aria-describedby={describedBy} className={MOBILE_TARGET}>
          {label}
        </Button>
      </AlertDialogTrigger>
    </ConfirmDialog>
  );
}

/**
 * The same confirmation, opened by something else, such as an item in a menu that has closed by then. Canceling sends focus
 * to `returnFocus`, since what opened it is gone; without one, it goes back as the dialog itself decides.
 */
export function ConfirmDialog({ open, onOpenChange, title, description, confirm, destructive = false, action, focusAfter, returnFocus, children }: Confirmation & { open: boolean; onOpenChange: (open: boolean) => void; returnFocus?: RefObject<HTMLElement | null>; children?: ReactNode }) {
  const [pending, setPending] = useState(false);
  const [acted, setActed] = useState(false);
  return (
    <AlertDialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      {children}
      <AlertDialogContent
        onEscapeKeyDown={(event) => pending && event.preventDefault()}
        onCloseAutoFocus={(event) => {
          if (acted) {
            event.preventDefault();
            setActed(false);
            focusAfter.current?.focus();
          } else if (returnFocus?.current) {
            event.preventDefault();
            returnFocus.current.focus();
          }
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">{title}</AlertDialogTitle>
          <AlertDialogDescription className="break-words">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant={destructive ? "destructive" : "default"}
            disabled={pending}
            onClick={async (event) => {
              // Closing waits for the answer.
              event.preventDefault();
              setPending(true);
              try {
                await action();
              } finally {
                setPending(false);
                setActed(true);
                onOpenChange(false);
              }
            }}
          >
            {pending ? "Working…" : confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
