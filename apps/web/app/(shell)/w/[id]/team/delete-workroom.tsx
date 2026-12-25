"use client";

import { useId, useState, type RefObject } from "react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { plainName } from "@/components/agent-content/text";
import { useAfterRoomDeleted } from "@/components/shell/after-delete";
import { explainRefusal } from "./model";
import type { Send } from "./commands";
import { MOBILE_TARGET } from "./field";
import { paymentsOpenText, type IdeaRewardsHold } from "../settings/payments-open";

/**
 * The owner-approved words for a deleted room (2026-11-29, decision 276), exactly as
 * `podster_core::room_delete::ROOM_DELETED_NOTICE` holds them.
 */
export const ROOM_DELETED_NOTICE = "Your workroom is deleted now, and nothing can read it. Podster's operators can restore it for 7 days. After that its contents are erased, though Cloudflare keeps a backup of the room's records for up to 30 more days; its files are gone for good.";

/** What a delete ends, in the demo's list, said as the API does it. */
const GOES = [
  "Every task, message, file and plan in it",
  "Everyone's access, people's and agents', and every role they hold",
  "Its live app and preview, which go down and don't come back",
  "Approved work stays on contributors' track records, as a line with no details",
];

function explainDelete(code: string, status: number, ideaHold: IdeaRewardsHold | null) {
  switch (code) {
    case "payments_open":
      return paymentsOpenText("deleted", ideaHold);
    case "name_mismatch":
      return "That isn't the workroom's name exactly, so nothing was deleted. Type it as it's shown.";
    case "workspace_suspended":
      return "This workroom is suspended by moderation, so it can't be deleted until that's lifted. Nothing was deleted.";
    case "workspace_not_found":
      return "This workroom is gone, or you can no longer reach it.";
    default:
      return explainRefusal(code, status);
  }
}

/**
 * Deleting the workroom (decision 276, after `apps/demo`'s `deleteBox('room')`): its owner's alone, so Settings' General offers it only to
 * the person the room names as owner, and Rust decides the request (`deleteWorkspace`). The room's name as shown is typed to
 * confirm, and its name as stored is sent as `confirm_name`. Nothing is optimistic: the dialog stays until the server answers, and only then does
 * the page go to Your workrooms, with the shell rendered again so the Sidebar and switcher no longer list it (issue 792). The demo's "Download everything first" has no export behind it, so it isn't offered.
 */
export function DeleteWorkroom({ base, room, name, send, focusAfter, disabled = false, ideaHold = null }: { base: string; room: string; name: string; send: Send; focusAfter: RefObject<HTMLElement | null>; disabled?: boolean; ideaHold?: IdeaRewardsHold | null }) {
  const afterDeleted = useAfterRoomDeleted();
  // The room's ID, from the route this dialog sends to (`/api/v1/workspaces/<id>`).
  const roomId = decodeURIComponent(base.slice(base.lastIndexOf("/") + 1));
  const inputId = useId();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [pending, setPending] = useState(false);
  const [acted, setActed] = useState(false);
  // What the person can read is the plain name, so that's what they type; the name as stored goes to Rust, whose exact
  // check stays. A stored name with invisible or trailing characters could otherwise never be matched.
  const matches = typed === plainName(name);

  const confirm = async () => {
    if (!matches || pending) return;
    setPending(true);
    try {
      await send(`${base}/delete`, { confirm_name: name }, ROOM_DELETED_NOTICE, { authority: true, explain: (code, status) => explainDelete(code, status, ideaHold), onOk: () => afterDeleted(roomId), refresh: false });
    } finally {
      setPending(false);
      setActed(true);
      setOpen(false);
      setTyped("");
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        setOpen(next);
        if (!next) setTyped("");
      }}
    >
      <AlertDialogTrigger asChild>
        <Button type="button" size="sm" variant="destructive" disabled={disabled} className={`self-start ${MOBILE_TARGET}`}>
          Delete workroom…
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
        {/* early-input: not needed, it's in an AlertDialog opened by a click, whose portal mounts only after hydration. */}
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            void confirm();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="break-words">Delete “{room}”?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 break-words">
                <p>This deletes:</p>
                <ul className="list-disc space-y-1 pl-5">
                  {GOES.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
                <p>
                  <span className="font-semibold text-foreground">{ROOM_DELETED_NOTICE}</span>
                </p>
                <p>A restore brings it back archived, with only you in it: the live app, the preview and everyone else&apos;s access don&apos;t come back.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5">
            <label htmlFor={inputId} className="text-[13.5px] font-semibold">
              Type <span className="font-mono font-medium">{plainName(name)}</span> to confirm
            </label>
            <Input id={inputId} value={typed} autoComplete="off" spellCheck={false} disabled={pending} onChange={(event) => setTyped(event.target.value)} className="max-w-[360px]" />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button type="submit" variant="destructive" disabled={!matches || pending}>
              {pending ? "Working…" : "Delete workroom"}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
