"use client";

import { useState, type ReactNode, type RefObject } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/design-system/button";

/**
 * A Ship decision, confirmed, on the design system's button. It stays open until the server answers, so nothing looks done
 * before it is, and focus then goes to `focusAfter`, which says what happened. `label` and `confirm` are this page's own
 * words: agent text never goes in them. `ariaLabel` names the control where several share a label.
 */
export function ShipConfirm({ label, ariaLabel, kind = "plain", size = "default", title, description, confirm, disabled = false, action, focusAfter }: { label: string; ariaLabel?: string; kind?: "ink" | "plain" | "ghost" | "danger"; size?: "sm" | "default" | "lg"; title: ReactNode; description: ReactNode; confirm: string; disabled?: boolean; action: () => Promise<unknown>; focusAfter: RefObject<HTMLElement | null> }) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [acted, setActed] = useState(false);
  return (
    <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
      <AlertDialogTrigger asChild>
        <Button type="button" kind={kind} size={size} disabled={disabled} aria-label={ariaLabel} className="max-md:h-11 max-md:px-4">
          {label}
        </Button>
      </AlertDialogTrigger>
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
          <AlertDialogDescription asChild>
            <div className="space-y-2 break-words text-sm text-muted-foreground">{description}</div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={pending}
            onClick={async (event) => {
              event.preventDefault();
              setPending(true);
              try {
                await action();
              } finally {
                setPending(false);
                setActed(true);
                setOpen(false);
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
