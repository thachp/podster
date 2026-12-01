"use client";

import { EllipsisIcon } from "lucide-react";
import type { RefObject } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/** One item, which only opens its own confirmation. Its scope, eligibility and wording stay with whoever offers it. */
export type AgentMenuItem = { id: string; label: string; destructive?: boolean; onSelect: () => void };

/**
 * The agent Sheet's overflow menu, beside Close (issue 737): the actions that end or hide something, each confirmed on its
 * own. Disconnect for a connected agent; Archive for a disconnected one (issue 783), which only hides it from the list.
 * Nothing is drawn without an item. `slot` is the header's place for it, and without one it shows where it's rendered.
 */
export function AgentActionsMenu({ items, disabled, triggerRef, slot }: { items: AgentMenuItem[]; disabled: boolean; triggerRef: RefObject<HTMLButtonElement | null>; slot: HTMLElement | null }) {
  if (items.length === 0) return null;
  const menu = (
    // Not modal, so a confirmation can open from an item once the menu has closed.
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button ref={triggerRef} type="button" variant="ghost" size="icon-sm" aria-label="More actions" disabled={disabled} className="size-11 sm:size-8">
          <EllipsisIcon aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {items.map((item) => (
          <DropdownMenuItem key={item.id} variant={item.destructive ? "destructive" : "default"} className="min-h-11 sm:min-h-8" onSelect={item.onSelect}>
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  return slot ? createPortal(menu, slot) : <div className="flex justify-end">{menu}</div>;
}
