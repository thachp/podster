"use client";

import { useState } from "react";
import { Button } from "@/components/design-system/button";
import { CommandNotice, useCommands } from "../team/commands";
import { roomPath, useRoomVersion } from "@/lib/room-version";
import { useOwnLatest } from "@/lib/own-latest";
import { explainRefusal } from "../team/model";
import { MONTHLY_LIMITS } from "../ideas/model";
import { IDEAS_WHO } from "./planning-text";

/**
 * Settings → General's "Ideas per person each month" (the demo's `ideasSettingRows()`): 1 to 20, the owner's alone, at the
 * room's policy version. A change applies from the next idea. Picking a number and saving are two steps, so arrowing through
 * the list sends nothing. Never optimistic: the saved value is the server's.
 */
export function IdeasLimit({ roomId, limit: read, policyVersion, mayChange, archived }: { roomId: string; limit: number; policyVersion: number | null; mayChange: boolean; archived: boolean }) {
  // What our own last save set, until the page's read catches up, so choosing the old number again can still be saved.
  const { value: limit, pageOnly, keep } = useOwnLatest(roomId, "ideas-limit", read, policyVersion);
  const commands = useCommands(useRoomVersion(`${roomPath(roomId)}/ideas/settings`, policyVersion));
  const [pending, setPending] = useState(false);
  const [chosen, setChosen] = useState(limit);
  if (!mayChange || archived || policyVersion === null) {
    return (
      <div className="flex flex-col gap-0.5 min-[560px]:items-end">
        <p>{limit}</p>
        <p className="text-[12.5px] text-faint">{archived && mayChange ? "Bring this workroom back to change this." : IDEAS_WHO}</p>
      </div>
    );
  }
  const change = async (next: number) => {
    if (next === limit || pending || commands.retrying) return;
    setPending(true);
    await commands.send(`/api/v1/workspaces/${encodeURIComponent(roomId)}/ideas/settings`, { monthly_limit: next }, `From the next idea, each person can send ${next} a month.`, { method: "PUT", whole: true, pageOnly, focus: true, explain: explainRefusal, onOk: (_data, sent) => keep(next, sent) });
    setPending(false);
  };
  return (
    <div className="flex flex-col gap-1.5 min-[560px]:items-end">
      <div className="flex items-center gap-2">
        <select aria-label="Ideas per person each month" className="h-8 w-auto rounded-md border border-control bg-surface px-2 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" value={chosen} disabled={pending || commands.retrying} onChange={(event) => setChosen(Number(event.target.value))}>
          {MONTHLY_LIMITS.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
        {chosen !== limit ? (
          <Button type="button" kind="plain" size="sm" disabled={pending || commands.retrying} onClick={() => void change(chosen)}>
            {pending ? "Saving…" : "Save"}
          </Button>
        ) : null}
      </div>
      <CommandNotice commands={commands} />
    </div>
  );
}
