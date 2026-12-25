"use client";

import { EllipsisIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { plainName } from "@/components/agent-content/text";
import { SheetFailureSlot, type SheetApi } from "@/components/sheet/target-sheet";
import { returnFocusIfFree } from "@/components/shell/return-focus";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useEarlyInput } from "@/hooks/use-early-input";
import { clientCommand } from "@/lib/gateway/client";

/** One item, which only opens its own confirmation. Its scope, eligibility and wording stay with whoever offers it. */
export type AgentMenuItem = { id: string; label: string; destructive?: boolean; onSelect: () => void };

/** The longest name the API takes, in UTF-8 bytes (`podster_core::agent_rename::MAX_NAME_BYTES`). */
export const MAX_AGENT_NAME_BYTES = 200;
/** Where a refused rename says why: inside its dialog, beside the field. */
export const RENAME_FAILURE_SLOT = "agent-rename";

/** Words for a refused rename. The API checks the name and who may; this only says what it answered. */
export function explainRename(code: string): string {
  switch (code) {
    case "invalid_argument":
      return "Use a name of 1 to 200 characters on one line, without line breaks or hidden characters.";
    case "agent_not_found":
    case "not_allowed":
      return "Only an admin of this agent's organization can rename it.";
    case "organization_deleted":
      return "This agent's organization is deleted, so it can't be renamed.";
    default:
      return "Podster couldn't rename it. Nothing changed.";
  }
}

/** What renaming needs from the Sheet: its commands, which reload it and the list behind it, and the name as stored. */
export type AgentRename = { api: SheetApi<unknown>; name: string };

/**
 * The agent Sheet's overflow menu, beside Close (issue 737): Rename agent (issue 847) for its organization's admins, then
 * the actions that end or hide something, each confirmed on its own. Disconnect for a connected agent; Archive for a
 * disconnected one (issue 783), which only hides it from the list. Nothing is drawn without an item. `slot` is the
 * header's place for it, and without one it shows where it's rendered.
 */
export function AgentActionsMenu({ items, disabled, triggerRef, slot, rename }: { items: AgentMenuItem[]; disabled: boolean; triggerRef: RefObject<HTMLButtonElement | null>; slot: HTMLElement | null; rename?: AgentRename }) {
  const [renaming, setRenaming] = useState(false);
  if (items.length === 0 && !rename) return null;
  const all: AgentMenuItem[] = rename ? [{ id: "rename", label: "Rename agent", onSelect: () => setRenaming(true) }, ...items] : items;
  const menu = (
    // Not modal, so a confirmation can open from an item once the menu has closed.
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button ref={triggerRef} type="button" variant="ghost" size="icon-sm" aria-label="More actions" disabled={disabled} className="size-11 sm:size-8">
          <EllipsisIcon aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {all.map((item) => (
          <DropdownMenuItem key={item.id} variant={item.destructive ? "destructive" : "default"} className="min-h-11 sm:min-h-8" onSelect={item.onSelect}>
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  return (
    <>
      {slot ? createPortal(menu, slot) : <div className="flex justify-end">{menu}</div>}
      {rename ? <RenameAgentDialog rename={rename} open={renaming} onClose={() => setRenaming(false)} returnTo={triggerRef} menuDisabled={disabled} /> : null}
    </>
  );
}

/**
 * Renaming an agent (issue 847, ruling 11): its display name only. Its ID, pairing, credentials, workrooms, roles, tasks and
 * history stay as they are. Names needn't be unique, so a swapped pair can be put right in any order. Nothing is
 * optimistic: the dialog stays until the server answers, a refusal shows inside it, and on success the Sheet reloads.
 */
function RenameAgentDialog({ rename, open, onClose, returnTo, menuDisabled }: { rename: AgentRename; open: boolean; onClose: () => void; returnTo: RefObject<HTMLButtonElement | null>; menuDisabled: boolean }) {
  const { api, name } = rename;
  const early = useEarlyInput();
  const inputId = useId();
  const [typed, setTyped] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // Focus goes back to the menu's button once it's closed, which may be after the Sheet's reload has enabled the button again.
  const refocus = useRef(false);
  useEffect(() => {
    if (open || menuDisabled || !refocus.current) return;
    refocus.current = false;
    returnFocusIfFree(returnTo.current);
  }, [open, menuDisabled, returnTo]);
  // Opened afresh with the name as it's shown now.
  const value = typed ?? plainName(name);
  const trimmed = value.trim();
  const tooLong = new TextEncoder().encode(trimmed).length > MAX_AGENT_NAME_BYTES;
  // Against the name as stored, so a name with characters `plainName` hides can still be put right.
  const unchanged = trimmed === name.trim();

  const close = () => {
    setTyped(null);
    onClose();
  };

  const submit = async () => {
    if (pending || trimmed === "" || tooLong || unchanged) return;
    setPending(true);
    try {
      const result = await api.run(({ target }) => clientCommand<unknown>(`/api/agents/${encodeURIComponent(target)}/rename`, { name: trimmed }), explainRename, RENAME_FAILURE_SLOT);
      if (result?.ok) close();
    } finally {
      setPending(false);
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (pending || next) return;
        close();
      }}
    >
      <AlertDialogContent
        onEscapeKeyDown={(event) => pending && event.preventDefault()}
        onCloseAutoFocus={(event) => {
          // Back to the menu's button, which opened it, as soon as it can take focus, unless the menu has been opened again.
          event.preventDefault();
          if (returnTo.current && !returnTo.current.disabled) returnFocusIfFree(returnTo.current);
          else refocus.current = true;
        }}
      >
        <form
          ref={early}
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="break-words">Rename “{plainName(name)}”</AlertDialogTitle>
            <AlertDialogDescription>Only its name changes. Its workrooms, roles, tasks, pairing and history stay as they are, and links to it keep working. Another agent may have the same name.</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5">
            <label htmlFor={inputId} className="text-[13.5px] font-semibold">
              Name
            </label>
            <Input id={inputId} value={value} autoComplete="off" spellCheck={false} disabled={pending} aria-invalid={tooLong || undefined} onChange={(event) => setTyped(event.target.value)} className="max-w-[360px]" />
            {tooLong ? <p className="text-sm">That name is too long. Use 200 characters or fewer.</p> : null}
          </div>
          <SheetFailureSlot api={api} at={RENAME_FAILURE_SLOT} />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button type="submit" disabled={pending || trimmed === "" || tooLong || unchanged}>
              {pending ? "Renaming…" : "Rename"}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
