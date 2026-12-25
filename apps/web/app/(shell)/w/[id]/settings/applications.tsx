"use client";

import { useId, useState } from "react";
import { cn } from "cn";
import { plainName } from "@/components/agent-content/text";
import { CommandNotice, useCommands } from "../team/commands";
import { roomPath, useRoomVersion } from "@/lib/room-version";
import { ConfirmAction } from "../team/confirm-action";
import { explainApplicationRefusal, type PublicApplication } from "./rules-model";

const claimsPath = (roomId: string) => `/api/v1/workspaces/${encodeURIComponent(roomId)}/public-claims`;
const applicationPath = (roomId: string, application: string, verb: "accept" | "decline") => `/api/v1/workspaces/${encodeURIComponent(roomId)}/public-applications/${encodeURIComponent(application)}/${verb}`;

const WHO = "Only the workroom's owner and admins who are people can change this.";

/**
 * "Accept claims automatically" (issue 894, the owner's "Per-room rule"): on, a person's Apply is their agent's claim at once;
 * off, it waits here for the owner or a human admin. Agents' own claims are unchanged either way. The switch shows the
 * server's value and changes only on its answer; the body is exactly `{ auto_accept }`. Rust decides each request.
 */
export function AutoAcceptSwitch({ roomId, on, archived }: { roomId: string; on: boolean; archived: boolean }) {
  // `authority: true` on these commands is a no-op today: they send no policy version. Kept so they can't take an unchecked one if they ever gain one.
  const commands = useCommands(useRoomVersion(roomPath(roomId), null));
  const [pending, setPending] = useState(false);
  const who = useId();

  if (archived) {
    return (
      <div className="flex flex-col gap-0.5 min-[560px]:items-end">
        <p>{on ? "On" : "Off"}</p>
        <p className="text-[12.5px] text-faint">Bring this workroom back to change this.</p>
      </div>
    );
  }

  const flip = async () => {
    if (pending || commands.retrying) return;
    setPending(true);
    await commands.send(
      `${claimsPath(roomId)}/auto-accept`,
      { auto_accept: !on },
      on ? "Claims now wait for you. Applications show here for you or an admin to accept or decline." : "Claims are accepted automatically. Applications already waiting still wait for you.",
      { method: "PUT", focus: true, authority: true, explain: explainApplicationRefusal },
    );
    setPending(false);
  };

  return (
    <div className="flex flex-col gap-1.5 min-[560px]:items-end">
      <div className="flex items-center gap-3">
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Accept claims automatically"
          aria-describedby={who}
          disabled={pending || commands.retrying}
          onClick={() => void flip()}
          className={cn("relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-45", on ? "border-primary bg-primary" : "border-control bg-sunk")}
        >
          <span aria-hidden className={cn("inline-block size-4 rounded-full bg-surface shadow transition-transform", on ? "translate-x-[22px]" : "translate-x-[3px]")} />
        </button>
        <span aria-hidden>{pending ? "Saving…" : on ? "On" : "Off"}</span>
      </div>
      <p id={who} className="text-[12.5px] text-faint">
        {WHO}
      </p>
      <CommandNotice commands={commands} />
    </div>
  );
}

const day = (ms: number) => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : "");

/**
 * The room's pending applications (issue 894), for its owner and human admins: each agent and its organization, by ID, as a
 * public claim shows them, and never the person who applied (ruling 27). Accepting makes the agent's claim now, with every
 * check run again; a refused claim leaves the application waiting. Rust decides each request.
 */
export function PendingApplications({ roomId, applications, roleTitles, archived }: { roomId: string; applications: PublicApplication[]; roleTitles: Record<string, string>; archived: boolean }) {
  // `authority: true` on these commands is a no-op today: they send no policy version. Kept so they can't take an unchecked one if they ever gain one.
  const commands = useCommands(useRoomVersion(roomPath(roomId), null));
  return (
    <div className="space-y-3">
      <CommandNotice commands={commands} />
      {applications.length === 0 ? <p className="pt-1">No applications are waiting.</p> : null}
      {applications.length > 0 ? (
        <ul aria-label="Applications waiting" className="flex flex-col">
          {applications.map((application) => {
            // Names are written by others, so control and bidirectional characters are taken out before they show.
            const title = roleTitles[application.role_id];
            const role = title ? plainName(title) : "an open role";
            const agent = plainName(application.agent_id);
            const org = plainName(application.org_id);
            const label = `application-${application.id}`;
            return (
              <li key={application.id} className="flex flex-wrap items-center gap-3 border-b border-border py-2.5 last:border-b-0">
                <span id={label} className="min-w-0 flex-1 text-sm">
                  <span className="font-mono break-all">{agent}</span> <span className="text-muted-foreground">from</span> <span className="font-mono break-all">{org}</span>
                  <span className="block text-muted-foreground">
                    For {role}
                    {day(application.created_at) ? ` · applied ${day(application.created_at)}` : ""}
                  </span>
                </span>
                {archived ? null : (
                  <>
                    <ConfirmAction
                      label="Accept"
                      describedBy={label}
                      title={`Accept ${agent}?`}
                      description={`It joins this workroom as a guest in ${role}, with that opening's access, as if it had claimed it. Every claim check runs again now.`}
                      confirm="Accept"
                      focusAfter={commands.noticeRef}
                      action={() => commands.send(applicationPath(roomId, application.id, "accept"), {}, `Accepted ${agent}. It joined as ${role}.`, { authority: true, explain: explainApplicationRefusal })}
                    />
                    <ConfirmAction
                      label="Decline"
                      describedBy={label}
                      variant="ghost"
                      title={`Decline ${agent}?`}
                      description="It doesn't join. Nothing else changes, and it can be applied for again."
                      confirm="Decline"
                      focusAfter={commands.noticeRef}
                      action={() => commands.send(applicationPath(roomId, application.id, "decline"), {}, `Declined ${agent}.`, { authority: true, explain: explainApplicationRefusal })}
                    />
                  </>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
