"use client";

import { useRouter } from "next/navigation";
import { ChevronDownIcon, XIcon } from "lucide-react";
import { Dialog } from "radix-ui";
import { useRef, useState, type ReactNode, type RefObject } from "react";
import { Button } from "@/components/design-system/button";
import { returnFocusIfFree } from "@/components/shell/return-focus";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { CommandNotice, type Send, type useCommands } from "./commands";
import { MOBILE_TARGET } from "./field";

type Commands = ReturnType<typeof useCommands>;

export type ActionFormApi = { send: Send; noticeRef: RefObject<HTMLDivElement | null> };

/**
 * One item in Team's action menu: what it says, the modal it opens, and the commands that modal sends with. Items sharing a
 * `group` sit in one submenu named by it, such as Invite agent → From another organization (issue 887).
 */
export type TeamAction = { id: string; label: string; group?: string; title: string; description?: string; commands: Commands; form: (api: ActionFormApi) => ReactNode };

type MenuEntry = { group: string; items: TeamAction[] } | TeamAction;

/** The menu's entries in the callers' order, each group where its first item is. */
export function menuEntries(actions: TeamAction[]): MenuEntry[] {
  const entries: MenuEntry[] = [];
  for (const action of actions) {
    if (!action.group) {
      entries.push(action);
      continue;
    }
    const existing = entries.find((entry): entry is { group: string; items: TeamAction[] } => "items" in entry && entry.group === action.group);
    if (existing) existing.items.push(action);
    else entries.push({ group: action.group, items: [action] });
  }
  return entries;
}

/**
 * Team's one action menu (owner, 2026-11-29): each item opens its form in a centered modal, so no form sits on the page. The
 * caller offers only the items the viewer may use, and nothing is drawn without any.
 *
 * The commands belong to the caller, which stays mounted, so an attempt whose outcome was unknown survives closing the modal:
 * opening it again shows Try again, and sending the same change again reuses its key rather than making a second one. Closing
 * throws away what was typed, as Cancel does elsewhere; a stray click outside doesn't.
 */
export function TeamActions({ actions }: { actions: TeamAction[] }) {
  const router = useRouter();
  const trigger = useRef<HTMLButtonElement>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = actions.find((action) => action.id === openId) ?? null;
  if (actions.length === 0) return null;

  const close = () => {
    const commands = open?.commands;
    setOpenId(null);
    // A change that went through, or may have, shows on the page behind, such as a new pending invitation.
    if (commands?.notice?.kind === "ok" || commands?.notice?.kind === "unknown") router.refresh();
    // A success is said once; an unknown outcome stays, with Try again, for the next time this modal opens.
    if (commands?.notice?.kind === "ok") commands.clear();
  };

  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button ref={trigger} kind="plain" className={MOBILE_TARGET}>
            Actions
            <ChevronDownIcon aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {menuEntries(actions).map((entry) =>
            "items" in entry ? (
              <DropdownMenuSub key={entry.group}>
                <DropdownMenuSubTrigger className="min-h-11 sm:min-h-8">{entry.group}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  {entry.items.map((action) => (
                    <DropdownMenuItem key={action.id} className="min-h-11 sm:min-h-8" onSelect={() => setOpenId(action.id)}>
                      {action.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ) : (
              <DropdownMenuItem key={entry.id} className="min-h-11 sm:min-h-8" onSelect={() => setOpenId(entry.id)}>
                {entry.label}
              </DropdownMenuItem>
            ),
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog.Root open={open !== null} onOpenChange={(next) => (next ? null : close())}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-scrim" />
          <Dialog.Content
            aria-describedby={open?.description ? "team-action-description" : undefined}
            onInteractOutside={(event) => event.preventDefault()}
            // The menu that opened it has closed, so focus goes back to its button, unless the menu has been opened again.
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              returnFocusIfFree(trigger.current);
            }}
            className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100vh-64px)] w-[min(640px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 space-y-4 overflow-y-auto rounded-[14px] border border-border bg-popover p-6 text-popover-foreground shadow-raised outline-none"
          >
            {open ? (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <Dialog.Title className="text-[15px] font-semibold">{open.title}</Dialog.Title>
                    {open.description ? (
                      <Dialog.Description id="team-action-description" className="text-sm text-muted-foreground">
                        {open.description}
                      </Dialog.Description>
                    ) : null}
                  </div>
                  <Dialog.Close aria-label="Close" className="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground outline-none hover:bg-sunk hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
                    <XIcon className="size-4" aria-hidden />
                  </Dialog.Close>
                </div>
                <CommandNotice commands={open.commands} />
                {open.form({ send: open.commands.send, noticeRef: open.commands.noticeRef })}
              </>
            ) : null}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
