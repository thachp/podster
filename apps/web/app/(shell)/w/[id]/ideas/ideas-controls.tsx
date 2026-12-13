"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { seedIdeasNav } from "@/components/shell/ideas-nav";
import { cn } from "cn";
import { Button } from "@/components/design-system/button";
import { ShowFilter } from "@/components/design-system/controls";
import { Panel } from "@/components/design-system/layout";
import { MODAL_WIDTH } from "@/components/sheet/target-sheet";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { CommandNotice, useCommands } from "../team/commands";
import { explainIdea, IdeaForm } from "./idea-form";
import { limitLine, pageHref, type IdeaSettings, type Show } from "./model";
import type { IdeaRewardOffer } from "./reward-model";

/** The inbox's "Show ▾" (the demo's `showFilter`): New, Decided, Everything or Archived, as the page's own query. */
export function ShowPicker({ roomId, value, items }: { roomId: string; value: Show; items: { value: Show; label: string }[] }) {
  const router = useRouter();
  return <ShowFilter items={items} value={value} onChange={(show) => router.push(pageHref(roomId, { tab: "inbox", show }), { scroll: false })} />;
}

/** What a successful send says: how many are left, from the count the server gave before it, which the server keeps. */
export const sentText = (settings: Pick<IdeaSettings, "remaining" | "monthly_limit">) => {
  const left = Math.max(0, settings.remaining - 1);
  return left > 0 ? `Sent. ${left} of ${settings.monthly_limit} left this month.` : "Sent. That was your last one this month.";
};

/**
 * Send an idea (the demo's `ideaSendBtn` and `ideaForm`): the button opens the form in a modal while the server says the
 * person may send. With none left this month it shows, disabled; while Ideas is off or the person is blocked, nothing shows,
 * and the page says why. A triager who sends one is taken to Your ideas, as the demo does.
 */
export function IdeaComposer({ roomId, settings, ownerName, roomName, triager, archived, offer = null }: { roomId: string; settings: IdeaSettings; ownerName: string; roomName: string; triager: boolean; archived: boolean; offer?: IdeaRewardOffer | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  if (archived || !settings.enabled || settings.blocked) return sent ? <p role="status" className="text-sm">{sent}</p> : null;
  if (!settings.can.submit) {
    if (settings.remaining > 0) return null;
    return (
      <Button type="button" kind="plain" disabled title={`You've sent ${settings.monthly_limit} this month`}>
        No ideas left this month
      </Button>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2.5">
      {sent ? (
        <p role="status" className="text-sm">
          {sent}
        </p>
      ) : null}
      <Button ref={opener} type="button" onClick={() => setOpen(true)}>
        Send an idea
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="center" className={cn("overflow-y-auto", MODAL_WIDTH)} onCloseAutoFocus={(event) => (event.preventDefault(), opener.current?.focus())}>
          <SheetHeader className="pb-0">
            <SheetTitle className="pr-8 text-lg">Send an idea</SheetTitle>
          </SheetHeader>
          <div className="px-4 pb-4">
            <IdeaForm
              roomId={roomId}
              idea={null}
              limitText={limitLine(settings)}
              offer={offer}
              ownerName={ownerName}
              roomName={roomName}
              onCancel={() => setOpen(false)}
              onSent={() => {
                setSent(sentText(settings));
                setOpen(false);
                if (triager) router.push(pageHref(roomId, { tab: "mine" }), { scroll: false });
                else router.refresh();
              }}
            />
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

/** Who is blocked from sending ideas here, for the owner and human admins, with Unblock (the demo's inbox section). */
export function BlockedList({ roomId, people, archived }: { roomId: string; people: { id: string; name: string }[]; archived: boolean }) {
  const commands = useCommands(null);
  const [pending, setPending] = useState<string | null>(null);
  const unblock = async (person: { id: string; name: string }) => {
    setPending(person.id);
    await commands.send(`/api/v1/workspaces/${encodeURIComponent(roomId)}/ideas/blocks/${encodeURIComponent(person.id)}`, {}, `${person.name} can send ideas again.`, { method: "DELETE", focus: true, explain: explainIdea });
    setPending(null);
  };
  return (
    <section aria-labelledby="ideas-blocked" className="flex flex-col gap-2.5">
      <h2 id="ideas-blocked" className="text-xs font-semibold tracking-wide text-faint uppercase">
        Blocked from sending ideas
      </h2>
      <CommandNotice commands={commands} />
      <Panel>
        <ul>
          {people.map((person) => (
            <li key={person.id} className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-[13px] last:border-b-0">
              <span className="min-w-0 flex-1">
                {person.name} <span className="text-faint">· still in the workroom; their ideas stay</span>
              </span>
              {archived ? null : (
                <Button type="button" kind="ghost" disabled={pending !== null || commands.retrying} onClick={() => void unblock(person)}>
                  Unblock
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Panel>
    </section>
  );
}

/** Tells the Sidebar what this page's own reads say about showing Ideas, so it doesn't ask again. Renders nothing. */
export function SeedIdeasNav({ roomId, on }: { roomId: string; on: boolean }) {
  useEffect(() => seedIdeasNav(roomId, on), [roomId, on]);
  return null;
}
