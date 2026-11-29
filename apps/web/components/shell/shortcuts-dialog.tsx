"use client";

import { XIcon } from "lucide-react";
import { Dialog } from "radix-ui";
import { Kbd } from "@/components/design-system/bits";
import { useReturnFocus } from "./return-focus";

/** Only the keys that work today. `J` and `]` work on a workroom's Board and its task Sheet. */
export const SHORTCUTS: { keys: string[]; does: string }[] = [
  { keys: ["⌘", "K"], does: "Jump to anything" },
  { keys: ["↑", "↓"], does: "Move through ⌘K's results" },
  { keys: ["↵"], does: "Open the result" },
  { keys: ["⌘", "B"], does: "Collapse or expand the sidebar" },
  { keys: ["J"], does: "Open the next task that needs you" },
  { keys: ["]"], does: "Open or close Finish your review" },
  { keys: ["⌘", "↵"], does: "Save an edit" },
  { keys: ["Esc"], does: "Close or cancel" },
  { keys: ["?"], does: "This list" },
];

/** The `?` list, a centred modal that scrolls inside itself. Esc closes it and focus goes back where it was. */
export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const focus = useReturnFocus();
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-scrim" />
        <Dialog.Content {...focus} data-slot="shortcuts-dialog" aria-describedby={undefined} className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100vh-64px)] w-[min(460px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[14px] border border-border bg-popover p-6 text-popover-foreground shadow-raised outline-none">
          <div className="mb-4 flex items-center justify-between gap-4">
            <Dialog.Title className="text-[15px] font-semibold">Keyboard shortcuts</Dialog.Title>
            <Dialog.Close aria-label="Close" className="grid size-8 place-items-center rounded-md text-muted-foreground outline-none hover:bg-sunk hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
              <XIcon className="size-4" aria-hidden />
            </Dialog.Close>
          </div>
          <p className="mb-3 text-sm text-muted-foreground">On Windows and Linux, use Ctrl for ⌘.</p>
          <dl className="flex flex-col">
            {SHORTCUTS.map((shortcut) => (
              <div key={shortcut.does} className="flex items-center justify-between gap-4 border-b border-border py-2.5 last:border-b-0">
                <dt className="flex gap-1">
                  {shortcut.keys.map((key) => (
                    <Kbd key={key}>{key}</Kbd>
                  ))}
                </dt>
                <dd className="text-right text-sm">{shortcut.does}</dd>
              </div>
            ))}
          </dl>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
