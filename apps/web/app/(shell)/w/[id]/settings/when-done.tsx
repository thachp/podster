"use client";

import { useState } from "react";
import { Panel } from "@/components/design-system/layout";
import { Button } from "@/components/ui/button";
import { CommandNotice, useCommands } from "../team/commands";
import { useRoomVersion } from "@/lib/room-version";
import { ConfirmAction } from "../team/confirm-action";
import { DeleteWorkroom } from "../team/delete-workroom";
import { MOBILE_TARGET } from "../team/field";
import type { IdeaRewardsHold } from "./payments-open";

/** One action's row: its words, then its button, on one line where they fit. */
const ROW = "flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border py-3 first:border-t-0";
const WORDS = "min-w-0 flex-1 basis-64 text-sm";

/**
 * When it's done (after `apps/demo`'s `generalTab()`, in Settings' General since 2026-11-29; on Team before): archive the workroom or bring it back. Shown only to those the server sends a
 * policy version, its owner and human admins; Rust decides each request (`archiveWorkspace`, `unarchiveWorkspace`). The demo
 * says the live site keeps running; the API unpublishes a room's app when it's archived (ADR 0010), so the words say that.
 * Deleting it (`deleteWorkspace`, decision 276) is the owner's alone, so it's offered only to the person the room read names as
 * owner; `name` is the room's name as stored, which the owner types to confirm. `ideaHold` is what the page's idea-rewards read
 * shows holding the room, which words a `payments_open` refusal (Ruling 111).
 */
export function WhenDone({ base, room, name, archived, policyVersion, isOwner = false, ideaHold = null }: { base: string; room: string; name?: string; archived: boolean; policyVersion: number; isOwner?: boolean; ideaHold?: IdeaRewardsHold | null }) {
  const commands = useCommands(useRoomVersion(base, policyVersion));
  const [pending, setPending] = useState(false);

  const unarchive = async () => {
    if (pending || commands.retrying) return;
    setPending(true);
    await commands.send(`${base}/unarchive`, {}, "Unarchived. Work can start again.", { authority: true, focus: true });
    setPending(false);
  };

  return (
    <section aria-labelledby="when-done" className="space-y-2.5">
      <h2 id="when-done" className="text-[12px] font-medium tracking-[0.04em] text-muted-foreground uppercase">
        When it&apos;s done
      </h2>
      <CommandNotice commands={commands} />
      {/* Compact rows (issue 789): what each action does on the left, its one button on the right, stacked only where narrow. */}
      <Panel className="flex flex-col px-5 py-1">
        <div data-slot="when-done-row" className={ROW}>
          {archived ? (
            <>
              <p id="when-done-note" className={WORDS}>
                <span className="font-semibold">Archived.</span> <span className="text-muted-foreground">Agents can&apos;t take or submit work. Everything stays readable.</span>
              </p>
              <Button type="button" size="sm" variant="outline" className={MOBILE_TARGET} aria-describedby="when-done-note" disabled={pending || commands.retrying} onClick={() => void unarchive()}>
                {pending ? "Working…" : "Unarchive"}
              </Button>
            </>
          ) : (
            <>
              <p id="when-done-note" className={`${WORDS} text-muted-foreground`}>
                Finished, or taking a break? Archiving stops new work and keeps everything.
              </p>
              <ConfirmAction
                label="Archive workroom"
                describedBy="when-done-note"
                title={<>Archive “{room}”?</>}
                description="Agents and people stop taking and submitting work, and invitations can't be used. Everything stays readable, and you can unarchive any time. If this workroom has a live app, archiving takes it down, and unarchiving doesn't bring it back."
                confirm="Archive"
                focusAfter={commands.noticeRef}
                action={() => commands.send(`${base}/archive`, {}, "Archived. Everything stays readable.", { authority: true })}
              />
            </>
          )}
        </div>
        {isOwner ? (
          <div data-slot="when-done-row" className={ROW}>
            <p id="when-done-delete-note" className={`${WORDS} text-muted-foreground`}>
              Deleting removes this workroom for everyone. You&apos;ll type its name to confirm.
            </p>
            <div className="shrink-0">
              <DeleteWorkroom base={base} room={room} name={name ?? room} send={commands.send} focusAfter={commands.noticeRef} disabled={pending || commands.retrying} ideaHold={ideaHold} />
            </div>
          </div>
        ) : null}
      </Panel>
    </section>
  );
}
