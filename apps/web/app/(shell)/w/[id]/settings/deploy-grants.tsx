"use client";

import { useId, useRef, useState } from "react";
import { ReadFailure } from "@/components/shell/read-failure";
import { Button } from "@/components/ui/button";
import { plainName } from "@/components/agent-content/text";
import { CommandNotice, useCommands, type Send } from "../team/commands";
import { roomPath, useRoomVersion } from "@/lib/room-version";
import { ConfirmAction } from "../team/confirm-action";
import { FIELD, MOBILE_TARGET } from "../team/field";
import type { Member } from "../team/model";
import { deployCandidates, explainDeployGrantRefusal, shortIds, type DeployGrants as DeployGrantsRead } from "./release-model";
import { dayOf, expiryFromDay, GRANT_STATE_LABELS } from "./repository-model";
import { StateBadge } from "./state-badge";

export type DeployGrantsProps = {
  roomId: string;
  read: DeployGrantsRead;
  /** The room's policy version: sent only to those who manage access, and the commands need it. */
  policyVersion: number | null;
  viewerId: string | null;
  members: Member[];
  /** The room's owner, who isn't in the members list, or null when they're offered nothing (they left their organization). */
  ownerId?: string | null;
  /** The room's organization: a person from another one is refused any repository grant, so isn't offered one. */
  roomOrg?: string | null;
  /** Names the server resolved, by principal ID. Anyone not named shows as their ID. */
  names: Record<string, string>;
};

/**
 * Deployment grants in Release (M6 step 6, ADR 0010). A `deploy` grant is the one a release's requester must hold: given
 * by the room's owner or an admin, as a person, to a participant, person or agent, not there through a public claim, and it counts
 * only while its giver still is one. Everything here is what the server's reads said, and the form, in the Actions menu's dialog, is offered
 * only where they say this viewer manages it. Rust decides each grant again, and checks it again at every release.
 */
export function DeployGrants({ roomId, read, policyVersion, viewerId, names }: DeployGrantsProps) {
  const commands = useCommands(useRoomVersion(roomPath(roomId), policyVersion));
  const { send } = commands;
  const titleId = useId();
  const after = useRef<HTMLDivElement>(null);
  const label = (id: string) => (id === viewerId ? "You" : plainName(names[id] ?? id));
  const base = `/api/v1/workspaces/${encodeURIComponent(roomId)}/repository/grants`;
  const take = (grantId: string) => send(`${base}/${encodeURIComponent(grantId)}`, {}, "Deployment grant taken back.", { authority: true, method: "DELETE", explain: explainDeployGrantRefusal });

  return (
    <section aria-labelledby={titleId} className="space-y-3">
      <h3 id={titleId} className="pt-2 font-medium">
        Deployment grants
      </h3>
      {read.kind === "off" ? (
        <div className="flex flex-wrap items-center gap-2">
          <StateBadge label="Off" meaning="neutral" />
          <span className="text-sm text-muted-foreground">Release is off in this workroom, so nobody can be given a deployment grant. Switch release on first.</span>
        </div>
      ) : null}
      {read.kind === "unavailable" ? (
        <div className="flex flex-wrap items-center gap-2">
          <StateBadge label="Unavailable" meaning="neutral" />
          <span className="text-sm text-muted-foreground">Podster doesn&apos;t offer deployment grants in this workroom: it needs a linked repository, and repositories have to be on for this deployment.</span>
        </div>
      ) : null}
      {read.kind === "failed" ? <ReadFailure /> : null}
      {read.kind === "on" ? (
        <>
          <div ref={after} tabIndex={-1} className="outline-none">
            <CommandNotice commands={commands} />
          </div>
          <p className="text-sm text-muted-foreground">Whoever holds a deployment grant, a person or an agent, can ask for a release of merged code. A grant never approves one: the owner or an admin approves each release, as a person. A grant counts only while whoever gave it is still the owner or an admin.</p>
          {read.grants.length === 0 ? (
            <p className="text-sm">Nobody holds a deployment grant here.</p>
          ) : (
            <ul aria-label="Deployment grants" className="divide-y rounded-lg border">
              {read.grants.map((grant) => (
                <li key={grant.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                  <div className="min-w-0 flex-1 basis-56 space-y-0.5 text-sm">
                    <p className="break-all font-medium">{label(grant.principal_id)}</p>
                    <p className="text-muted-foreground">
                      Given by <span className="break-all">{label(grant.delegated_by)}</span> on {dayOf(grant.created_at)} · {grant.expires_at === null ? "No expiry" : `Expires ${dayOf(grant.expires_at)}`}
                    </p>
                    {/* Display only: the API checks the grant again at every release. */}
                    <p className="text-muted-foreground">As last read: {GRANT_STATE_LABELS[grant.state] ?? grant.state}</p>
                  </div>
                  {policyVersion !== null ? (
                    <ConfirmAction
                      label="Take back"
                      destructive
                      title={`Take back ${label(grant.principal_id)}'s deployment grant?`}
                      description="They can't ask for a release any more. A release they asked for that isn't live yet fails at its next check. Their place in this workroom doesn't change."
                      confirm="Take back"
                      action={() => take(grant.id)}
                      focusAfter={after}
                    />
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {read.mayGive ? <p className="text-sm text-muted-foreground">Give a deployment grant from Actions, at the top of Settings.</p> : null}
        </>
      ) : null}
    </section>
  );
}

export type DeployGrantFormProps = Pick<DeployGrantsProps, "roomId" | "viewerId" | "members" | "ownerId" | "roomOrg" | "names">;

/**
 * The owner's and admins' form for giving a deployment grant, in the dialog Settings' Actions menu opens (issue 789). Offered
 * only where the server's reads say this viewer manages it (`mayGive`), and Rust decides each grant. `send` and `clear` are
 * the dialog's commands, so what the server answered shows in the dialog.
 */
export function DeployGrantForm({ roomId, viewerId, members, ownerId = null, roomOrg = null, names, send, clear }: DeployGrantFormProps & { send: Send; clear: () => void }) {
  const ids = { who: useId(), expiry: useId(), expiryHint: useId() };
  const [who, setWho] = useState("");
  const [day, setDay] = useState("");
  const [pending, setPending] = useState(false);
  const label = (id: string) => (id === viewerId ? "You" : plainName(names[id] ?? id));
  const base = `/api/v1/workspaces/${encodeURIComponent(roomId)}/repository/grants`;
  const expiry = expiryFromDay(day, Date.now());
  const candidates = deployCandidates(members, ownerId, roomOrg);
  const short = shortIds(candidates.filter((candidate) => candidate.kind === "person").map((candidate) => candidate.principal_id));

  const give = async () => {
    if (pending || !who || expiry.problem) return;
    setPending(true);
    const body: Record<string, unknown> = { principal_id: who, action: "deploy" };
    if (expiry.at !== null) body.expires_at = expiry.at;
    await send(base, body, `Gave ${label(who)} a deployment grant. Each release it asks for still needs the owner's or an admin's approval.`, {
      authority: true,
      focus: true,
      explain: explainDeployGrantRefusal,
      onOk: () => {
        setWho("");
        setDay("");
      },
    });
    setPending(false);
  };

  return (
    // early-input: not needed, it opens in Settings' action-menu dialog (TeamActions) after a click, whose portal mounts only after hydration.
    <form
      aria-label="Give a deployment grant"
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        void give();
      }}
    >
      <div className="space-y-1">
        <label htmlFor={ids.who} className="text-sm font-medium">
          Who
        </label>
        <select
          id={ids.who}
          className={FIELD}
          value={who}
          disabled={pending}
          onChange={(event) => {
            clear();
            setWho(event.target.value);
          }}
        >
          <option value="">Choose a participant</option>
          {candidates.map((member) => (
            <option key={member.principal_id} value={member.principal_id}>
              {/* A person shows as a person, by name and a short ID, so two of one name are told apart. */}
              {member.kind === "agent" ? `${member.principal_id} · ${label(member.principal_id)} (agent)` : `${short[member.principal_id]} · ${label(member.principal_id)} (${member.owner ? "owner" : "person"})`}
            </option>
          ))}
        </select>
        {candidates.length === 0 ? <p className="text-sm text-muted-foreground">Nobody here can hold one. Someone who joined from the public page can&apos;t.</p> : null}
      </div>
      <div className="space-y-1">
        <label htmlFor={ids.expiry} className="text-sm font-medium">
          Expires (optional)
        </label>
        <input id={ids.expiry} type="date" className={`${FIELD} w-auto`} value={day} disabled={pending} aria-invalid={expiry.problem !== null} aria-describedby={ids.expiryHint} onChange={(event) => setDay(event.target.value)} />
        <p id={ids.expiryHint} aria-live="polite" className={expiry.problem ? "text-sm text-foreground" : "text-sm text-muted-foreground"}>
          {expiry.problem ?? "At most a year from now. It ends at the end of that day, UTC. Leave empty for no expiry."}
        </p>
      </div>
      <Button type="submit" size="sm" className={MOBILE_TARGET} disabled={pending || !who || expiry.problem !== null}>
        {pending ? "Giving…" : "Give the grant"}
      </Button>
    </form>
  );
}
