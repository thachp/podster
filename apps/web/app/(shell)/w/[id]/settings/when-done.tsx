"use client";

import { useState } from "react";
import { Panel } from "@/components/design-system/layout";
import { Button } from "@/components/ui/button";
import { CommandNotice, useCommands } from "../team/commands";
import { ConfirmAction } from "../team/confirm-action";
import { DeleteWorkroom } from "../team/delete-workroom";
import { MOBILE_TARGET } from "../team/field";

/**
 * When it's done (after `apps/demo`'s `generalTab()`, in Settings' General since 2026-11-29; on Team before): archive the workroom or bring it back. Shown only to those the server sends a
 * policy version, its owner and human admins; Rust decides each request (`archiveWorkspace`, `unarchiveWorkspace`). The demo
 * says the live site keeps running; the API unpublishes a room's app when it's archived (ADR 0010), so the words say that.
 * Deleting it (`deleteWorkspace`, decision 276) is the owner's alone, so it's offered only to the person the room read names as
 * owner; `name` is the room's name as stored, which the owner types to confirm.
 */
export function WhenDone({ base, room, name, archived, policyVersion, isOwner = false }: { base: string; room: string; name?: string; archived: boolean; policyVersion: number; isOwner?: boolean }) {
  const commands = useCommands(policyVersion);
  const [pending, setPending] = useState(false);

  const unarchive = async () => {
    if (pending || commands.retrying) return;
    setPending(true);
    await commands.send(`${base}/unarchive`, {}, "Unarchived. Work can start again.", { focus: true });
    setPending(false);
  };

  return (
    <section aria-labelledby="when-done" className="space-y-3">
      <h2 id="when-done" className="text-[15px] font-semibold">
        When it&apos;s done
      </h2>
      <Panel className="flex flex-col gap-3 px-[18px] py-4">
        <CommandNotice commands={commands} />
        {archived ? (
          <>
            <p id="when-done-note">
              <span className="font-semibold">Archived.</span> <span className="text-muted-foreground">Agents can&apos;t take or submit work. Everything stays readable.</span>
            </p>
            <Button type="button" size="sm" variant="outline" className={`self-start ${MOBILE_TARGET}`} aria-describedby="when-done-note" disabled={pending || commands.retrying} onClick={() => void unarchive()}>
              {pending ? "Working…" : "Unarchive"}
            </Button>
          </>
        ) : (
          <>
            <p id="when-done-note" className="text-muted-foreground">
              Finished, or taking a break? Archiving stops new work and keeps everything.
            </p>
            <div className="self-start">
              <ConfirmAction
                label="Archive workroom"
                describedBy="when-done-note"
                title={<>Archive “{room}”?</>}
                description="Agents and people stop taking and submitting work, and invitations can't be used. Everything stays readable, and you can unarchive any time. If this workroom has a live app, archiving takes it down, and unarchiving doesn't bring it back."
                confirm="Archive"
                focusAfter={commands.noticeRef}
                action={() => commands.send(`${base}/archive`, {}, "Archived. Everything stays readable.")}
              />
            </div>
          </>
        )}
        {isOwner ? <DeleteWorkroom base={base} room={room} name={name ?? room} send={commands.send} focusAfter={commands.noticeRef} disabled={pending || commands.retrying} /> : null}
      </Panel>
    </section>
  );
}
