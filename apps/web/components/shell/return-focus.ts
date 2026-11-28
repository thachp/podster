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
