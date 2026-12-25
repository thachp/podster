"use client";

import { useRef } from "react";

/**
 * Radix gives focus back to a dialog's trigger, and these dialogs open from keys, from the account menu and from the top
 * bar, so there's no one trigger. This remembers what had focus when one opened and gives it back when it closes, or the
 * page's main region if that has gone.
 */
export function useReturnFocus() {
  const before = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: () => {
      before.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    },
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      const target = before.current?.isConnected ? before.current : document.getElementById("main-content");
      target?.focus();
      before.current = null;
    },
  };
}

/**
 * Gives focus back to `target` as a dialog finishes closing, unless something else has taken it meanwhile. Radix runs a dialog's
 * onCloseAutoFocus on a timer after the dialog has gone, and by then the person may already have opened the menu that opened it
 * again. Focusing that menu's button then is a focus outside the open menu, which closes a non-modal one (887 staging run 9).
 * Answers whether it moved focus.
 */
export function returnFocusIfFree(target: HTMLElement | null | undefined): boolean {
  if (!target?.isConnected) return false;
  const active = document.activeElement;
  if (active !== null && active !== document.body) return false;
  target.focus();
  return true;
}
