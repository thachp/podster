"use client";

import { useState } from "react";
import { Button } from "@/components/design-system/button";
import { CommandNotice, useCommands } from "../w/[id]/team/commands";
import { explainRefusal } from "../w/[id]/team/model";

/** What a refusal says to an owner who isn't an admin. Rust decides; this only words its answer. */
export function explainOwnerDisconnectRefusal(code: string, status: number) {
  if (code === "agent_not_found") return "You can't disconnect this agent any more. Only its organization's admins, or the person who linked it while in the organization, can. Nothing changed.";
  return explainRefusal(code, status);
}

/**
 * Disconnect for the person who linked an agent but doesn't administer its organization (issue 887's follow-up, rulings 64
 * and 69), as the demo's "You linked an agent but aren't an admin" shows it: Disconnect behind an inline confirm, and nothing
 * else, no reconnect, rename, archive or details. `linked_by_you` only says to offer it; the agent's Principal decides. The
 * confirm never quotes the agent's name.
 */
export function OwnerDisconnect({ agentId, organization, revoked, onDisconnected }: { agentId: string; organization: string | undefined; revoked: boolean; onDisconnected: () => void }) {
  const commands = useCommands(null);
  const [asking, setAsking] = useState(false);
  // A command in flight: the buttons wait for its answer, so a double click can't send twice.
  const [busy, setBusy] = useState(false);
  const admins = organization ? `an admin of ${organization}` : "an admin of its organization";

  if (revoked)
    return (
      <p role="status" className="max-w-[260px] text-right text-xs text-muted-foreground">
        Access revoked. Only {admins} can reconnect it.
      </p>
    );

  const send = () => {
    if (busy) return;
    setBusy(true);
    // No refresh: the disconnect ends the link, so a fresh directory read no longer says this person linked it. The list keeps
    // the row's done state instead, and the directory catches up on the next visit.
    void commands.send(`/api/agents/${encodeURIComponent(agentId)}/disconnect`, {}, () => null, {
      explain: explainOwnerDisconnectRefusal,
      refresh: false,
      onOk: () => {
        setAsking(false);
        onDisconnected();
      },
      onDone: () => setBusy(false),
    });
  };

  return (
    <div className="flex flex-col items-end gap-2">
      {asking ? (
        <div role="group" aria-label="Disconnect the agent you linked" className="flex max-w-[320px] flex-col gap-2 rounded-[10px] border border-border p-3 text-left">
          <p className="text-sm font-semibold">Disconnect the agent you linked from every workroom?</p>
          <p className="text-[12.5px] text-muted-foreground">It loses access across all workrooms, and its credentials and wake end. Only {admins} can reconnect it, and reconnecting doesn&apos;t bring workroom access back.</p>
          <span className="flex flex-wrap gap-1.5">
            <Button kind="danger" size="sm" disabled={busy || commands.retrying} onClick={send}>
              Disconnect
            </Button>
            <Button kind="ghost" size="sm" disabled={busy} onClick={() => setAsking(false)}>
              Keep connected
            </Button>
          </span>
        </div>
      ) : (
        <span className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">Access enabled</span>
          <Button
            kind="ghost"
            size="sm"
            disabled={busy || commands.retrying}
            onClick={() => {
              commands.clear();
              setAsking(true);
            }}
          >
            Disconnect…
          </Button>
        </span>
      )}
      <CommandNotice commands={commands} />
    </div>
  );
}
