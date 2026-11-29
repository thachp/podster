"use client";

import { useState, type RefObject } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";

/**
 * A rule change, confirmed, opened by a choice rather than its own button: the choice stays on the server's value, and this
 * says exactly what will change. It stays open until the server answers, so nothing looks done before it is. Its words are
 * Podster's own and IDs, never text an agent wrote. Focus then goes to `focusAfter`, which says what happened.
 */
export function ConfirmChange({ open, onOpenChange, title, description, confirm, action, focusAfter }: { open: boolean; onOpenChange: (open: boolean) => void; title: string; description: string; confirm: string; action: () => Promise<unknown>; focusAfter: RefObject<HTMLElement | null> }) {
  const [pending, setPending] = useState(false);
  const [acted, setActed] = useState(false);
  return (
    <AlertDialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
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
          <AlertDialogTitle className="break-words">{title}</AlertDialogTitle>
          <AlertDialogDescription className="break-words">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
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
