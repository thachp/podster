"use client";

import { useId, useRef, useState } from "react";
import { cn } from "cn";
import { Button } from "@/components/design-system/button";
import { CommandNotice, useCommands } from "../team/commands";
import { roomPath, useRoomVersion } from "@/lib/room-version";
import { useOwnLatest } from "@/lib/own-latest";
import { explainRefusal } from "../team/model";
import { useFeatureToast, useRefocus } from "./feature-toasts";
import { SHIP_OFF_CONFIRM, SHIP_WHO } from "./planning-text";

const explain = (code: string, status: number) => (code === "workspace_archived" ? "This workroom is archived, so nothing changed. Bring it back to change this." : explainRefusal(code, status));

/**
 * Settings → General → Features' Ship switch (issue 891; the demo's `shipSwitch()`): the room's owner and human admins, whom
 * the server sends a policy version, turn it on at once, or off after a confirm saying what it does and that it takes nothing
 * down. In a room on an existing repository it's off and locked, with no control. Everyone else reads whether it's on. Never
 * optimistic: it shows the server's value, and Rust decides each request again (`setShip`).
 */
export function ShipSwitch({ roomId, on: read, locked, policyVersion, manages, archived }: { roomId: string; on: boolean; locked: boolean; policyVersion: number | null; manages: boolean; archived: boolean }) {
  // What our own last change set, until the page's read catches up, so a second change before the refresh lands starts from it.
  const { value: on, pageOnly, keep } = useOwnLatest(roomId, "ship", read, policyVersion);
  const commands = useCommands(useRoomVersion(roomPath(roomId), policyVersion));
  const [pending, setPending] = useState(false);
  const [asking, setAsking] = useState(false);
  const who = useId();
  const toasts = useFeatureToast(commands, "Ship", !on);
  const control = useRef<HTMLButtonElement>(null);
  const refocus = useRefocus(control, pending || commands.retrying || asking, true);

  if (locked) {
    return (
      <div className="flex flex-col gap-0.5 min-[560px]:items-end">
        <button type="button" role="switch" aria-checked={false} aria-label="Ship" disabled aria-disabled title="Off in workrooms on your own repository" className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-control bg-sunk opacity-45">
          <span aria-hidden className="inline-block size-4 translate-x-[3px] rounded-full bg-surface shadow" />
        </button>
        <p className="text-[12.5px] text-faint">Locked</p>
      </div>
    );
  }
  if (!manages || archived) {
    return (
      <div className="flex flex-col gap-0.5 min-[560px]:items-end">
        <p>{on ? "On" : "Off"}</p>
        <p className="text-[12.5px] text-faint">{archived && manages ? "Bring this workroom back to change this." : SHIP_WHO}</p>
      </div>
    );
  }

  const send = async (next: boolean) => {
    if (pending || commands.retrying) return;
    setPending(true);
    setAsking(false);
    // The confirm button that has focus is about to go: focus comes back to the switch once it's enabled again.
    if (toasts) refocus();
    await commands.send(`/api/v1/workspaces/${encodeURIComponent(roomId)}/ship`, { ship: next }, next ? "Ship turned on. Releases, previews and the app's settings are back as they were." : "Ship turned off. The live release keeps serving.", { authority: true, pageOnly, method: "PUT", focus: !toasts, explain, onOk: (_data, sent) => keep(next, sent) });
    setPending(false);
  };

  return (
    <div className="flex flex-col gap-1.5 min-[560px]:items-end">
      <div className="flex items-center gap-3">
        <button
          ref={control}
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Ship"
          aria-describedby={who}
          disabled={pending || commands.retrying}
          onClick={() => (on ? setAsking(true) : void send(true))}
          className={cn("relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-45", on ? "border-primary bg-primary" : "border-control bg-sunk")}
        >
          <span aria-hidden className={cn("inline-block size-4 rounded-full bg-surface shadow transition-transform", on ? "translate-x-[22px]" : "translate-x-[3px]")} />
        </button>
        <span aria-hidden>{pending ? "Saving…" : on ? "On" : "Off"}</span>
      </div>
      <p id={who} className="text-[12.5px] text-faint">
        {SHIP_WHO}
      </p>
      {asking ? (
        <div role="group" aria-label="Turn off Ship?" className="flex flex-col gap-2 rounded-[10px] border border-border bg-surface p-3 text-left">
          <b>Turn off Ship?</b>
          <p className="text-sm text-muted-foreground">{SHIP_OFF_CONFIRM}</p>
          <div className="flex gap-2">
            <Button kind="need" needsYou size="sm" onClick={() => void send(false)}>
              Turn off Ship
            </Button>
            <Button
              kind="ghost"
              size="sm"
              onClick={() => {
                refocus();
                setAsking(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      {/* Inside Features only an unknown outcome or a signed-out person stays here; the rest is a toast (issue 958). */}
      <CommandNotice commands={commands} />
    </div>
  );
}
