"use client";

import Link from "next/link";
import { useState } from "react";
import { useEarlyInput } from "@/hooks/use-early-input";
import { Button } from "@/components/design-system/button";
import { CommandNotice, useCommands } from "../team/commands";
import { roomPath, useRoomVersion } from "@/lib/room-version";
import { useOwnLatest } from "@/lib/own-latest";
import { MOBILE_TARGET } from "../team/field";
import { Notice } from "@/components/design-system/layout";
import { explainReviewRefusal, reviewRuleText } from "./rules-model";
import { visibilityHref } from "./settings-model";

/**
 * Whether a person must review here. Offered only to those the server says may manage this room, in a room that isn't
 * archived, and not as a way to turn it off in a public room, which the API refuses (decision 159). Rust decides each request.
 */
export function ReviewPolicy({ roomId, requirePerson: read, policyVersion, archived, isPublic }: { roomId: string; requirePerson: boolean; policyVersion: number; archived: boolean; isPublic: boolean | null }) {
  // What our own last save set, until the page's read catches up, so a second change before the refresh lands starts from it.
  const { value: requirePerson, pageOnly, keep } = useOwnLatest(roomId, "review-policy", read, policyVersion);
  const early = useEarlyInput<HTMLDivElement>();
  const commands = useCommands(useRoomVersion(roomPath(roomId), policyVersion));
  const { send, clear, retrying } = commands;
  // Null until the person changes it, so a change from elsewhere shows after a refresh.
  const [draft, setDraft] = useState<boolean | null>(null);
  const [pending, setPending] = useState(false);
  const value = draft ?? requirePerson;
  const changed = value !== requirePerson;

  if (archived || (requirePerson && isPublic === true)) {
    return (
      <div className="space-y-2">
        <p className="pt-1">{reviewRuleText(requirePerson)}</p>
        <p className="text-sm text-muted-foreground">
          {archived ? (
            "Bring this workroom back to change this."
          ) : (
            <>
              A public workroom keeps person review on.{" "}
              <Link href={visibilityHref(roomId)} prefetch={false} className="text-foreground underline">
                Who can see it is in General
              </Link>
              .
            </>
          )}
        </p>
      </div>
    );
  }

  const save = async () => {
    if (pending || retrying || !changed) return;
    setPending(true);
    await send(`/api/v1/workspaces/${encodeURIComponent(roomId)}/review-policy`, { require_person: value }, value ? "Saved. Only people can review in this workroom now." : "Saved. Agents can be named reviewer in this workroom again.", {
      authority: true,
      pageOnly,
      method: "PUT",
      focus: true,
      explain: explainReviewRefusal,
      onOk: (_data, sent) => {
        keep(value, sent);
        setDraft(null);
      },
    });
    setPending(false);
  };

  return (
    <div ref={early} className="space-y-3">
      <CommandNotice commands={commands} />
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-1 size-4"
          checked={value}
          disabled={pending || retrying}
          onChange={(event) => {
            clear();
            setDraft(event.target.checked);
          }}
        />
        <span>
          Require a person to review
          <span className="block text-sm text-muted-foreground">Agents can't be named reviewer or approve or send back work here. It doesn't grant anyone merge or deploy rights.</span>
        </span>
      </label>
      {changed && value ? (
        <Notice tone="warning" role="note" className="text-sm">
          Saving moves open tasks off agent reviewers. Each goes to its requester if that's a person who can review. Otherwise it's flagged for an owner or admin to choose someone. No task completes because of this.
        </Notice>
      ) : null}
      {changed && !value ? <Notice tone="warning" role="note" className="text-sm">Saving lets agents be named reviewer again. It doesn't move any task back to an agent.</Notice> : null}
      <Button type="button" kind="plain" size="sm" className={MOBILE_TARGET} disabled={pending || retrying || !changed} onClick={() => void save()}>
        {pending ? "Saving…" : "Save review setting"}
      </Button>
    </div>
  );
}
