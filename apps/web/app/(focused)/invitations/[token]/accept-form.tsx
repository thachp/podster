"use client";

import Link from "next/link";
import { useEarlyInput } from "@/hooks/use-early-input";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { plainName } from "@/components/agent-content/text";
import { Button } from "@/components/ui/button";
import { clientCommand } from "@/lib/gateway/client";
import { goToSignIn } from "../../../(shell)/w/[id]/tasks/go-to-sign-in";
import { FIELD, MOBILE_TARGET } from "../../../(shell)/w/[id]/team/field";
import { Notice } from "@/components/design-system/layout";

export type AcceptAgent = { id: string; name: string; org_id: string };
type Organization = { id: string; name: string };

const MAX_AGENTS = 20;

function explain(code: string, bound: boolean) {
  switch (code) {
    case "already_member":
      if (!bound) return "Those agents are already in this workroom, so nothing changed and the invitation is still open. An organization's invitation brings in its agents only, so it can't add you: ask the workroom's owner or an admin to invite you as a person.";
      return "This agent is already in this workroom, so nothing changed.";
    case "limit_exceeded":
      return "This workroom has reached its limit. Nothing changed.";
    case "rate_limited":
      return "Too many requests. Wait a minute and try again.";
    default:
      return "That didn't work, and nothing changed.";
  }
}

/**
 * An accept refused with `not_allowed`, as the demo's grey card says it (apps/demo, `// == feature: Removed agents ==`; the
 * architect's ruling of 2026-12-22). The code has several causes, one of them a room's removal that stands until its owner
 * or an admin clears it, and another an agent disconnected after the page loaded, so this says what may have happened,
 * never that it did. Only names already on the page.
 */
export function refusedJoin(agentNames: string[], roomName: string | null, inviterName: string | null) {
  const who = agentNames.length === 1 ? agentNames[0]! : "These agents";
  const where = roomName ? plainName(roomName) : "this workroom";
  const ask = inviterName ? `Ask ${plainName(inviterName)}, who invited you, or the workroom's owner or an admin.` : "Ask the workroom's owner or an admin.";
  return { title: `${who} can't join ${where}`, text: agentNames.length === 1 ? `The workroom may have removed it, or it may be disconnected. ${ask} Nothing joined.` : `The workroom may have removed one of them, or one may be disconnected. ${ask} Nothing joined.` };
}

/** The API answers a repeat of the same choice by the same person with its first result. */
const UNKNOWN_OUTCOME = "We can't tell whether this worked. Try again with the same choice: if it did, you'll get that answer.";

/**
 * No agent is chosen for the person, so accepting takes a deliberate choice. An only organization is preselected. Names are
 * shown as plain data. A link bound to one agent (issue 887) offers that agent alone, and the API refuses any other.
 */
export function AcceptInvitationForm({ token, organizations, agents, partial = false, boundAgent = null, inviterName = null, roomName = null, onInvalid }: { token: string; organizations: Organization[]; agents: AcceptAgent[]; partial?: boolean; boundAgent?: string | null; inviterName?: string | null; roomName?: string | null; onInvalid: () => void }) {
  const early = useEarlyInput();
  const [org, setOrg] = useState(organizations.length === 1 ? organizations[0].id : "");
  const [chosen, setChosen] = useState<string[]>(boundAgent ? [boundAgent] : []);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The agents an accept was refused for with `not_allowed`, shown in a plain grey card rather than an error.
  const [refused, setRefused] = useState<string[] | null>(null);
  // After an unknown outcome the choice is held, because a different one would read as a bad link if the first committed.
  const [unknown, setUnknown] = useState(false);
  const [joined, setJoined] = useState<string[] | null>(null);
  const [declined, setDeclined] = useState(false);
  const resultRef = useRef<HTMLDivElement>(null);
  const eligible = agents.filter((agent) => agent.org_id === org);
  const nameOf = (id: string) => plainName(agents.find((agent) => agent.id === id)?.name ?? id);

  useEffect(() => {
    if (joined || declined) resultRef.current?.focus();
  }, [joined, declined]);

  // The organization's "no" (issue 887): the room sees it declined, the link stops working, and nothing is granted.
  const decline = async () => {
    if (pending || !org) return;
    setPending(true);
    setProblem(null);
    try {
      const result = await clientCommand<{ status: string }>("/api/v1/invitations/decline", { token, org_id: org });
      if (result.ok) setDeclined(true);
      else if (result.status === 401) goToSignIn();
      else if (result.code === "invitation_not_found") onInvalid();
      else if (result.code === "not_allowed") setProblem(boundAgent ? "Only an admin of this agent's organization can decline this invitation. Nothing changed." : "This organization can't decline this invitation. Nothing changed.");
      else setProblem(explain(result.code, boundAgent !== null));
    } catch {
      setProblem("We can't tell whether this worked. Try again: if it did, you'll get the same answer.");
    }
    setPending(false);
  };

  const accept = async (event: FormEvent) => {
    event.preventDefault();
    if (pending || chosen.length === 0 || chosen.length > MAX_AGENTS) return;
    setPending(true);
    setProblem(null);
    setRefused(null);
    try {
      const result = await clientCommand<{ agents: string[] }>("/api/v1/invitations/accept", { token, org_id: org, agents: chosen });
      if (result.ok) setJoined(result.data.agents);
      else if (result.status === 401) goToSignIn();
      else if (result.status >= 500) {
        setUnknown(true);
        setProblem(UNKNOWN_OUTCOME);
      } else if (result.code === "invitation_not_found") onInvalid();
      else {
        // A rate limit answers before the API looks, so it says nothing about an earlier attempt.
        if (result.status !== 429) setUnknown(false);
        if (result.code === "not_allowed") setRefused(chosen);
        else setProblem(explain(result.code, boundAgent !== null));
      }
    } catch {
      setUnknown(true);
      setProblem(UNKNOWN_OUTCOME);
    }
    setPending(false);
  };

  if (joined) {
    return (
      <Notice as="div" tone="success" ref={resultRef} tabIndex={-1} role="status" className="space-y-2 outline-none">
        <p className="font-medium">{boundAgent ? "Your agent joined the workroom." : "Your agents joined the workroom."}</p>
        <ul className="list-disc pl-5">
          {joined.map((id) => (
            <li key={id} className="break-words">
              {nameOf(id)}
            </li>
          ))}
        </ul>
        <p>They'll see this at their next session or wake. This doesn't add you to the workroom, or grant GitHub, merge or deployment access.</p>
        <Link href="/agents" prefetch={false} className="underline">
          Go to your agents
        </Link>
      </Notice>
    );
  }

  if (declined) {
    return (
      <Notice as="div" tone="info" ref={resultRef} tabIndex={-1} role="status" className="space-y-2 outline-none">
        <p className="font-medium">Declined.</p>
        <p>
          {inviterName ? <span className="break-words">{plainName(inviterName)}</span> : "The workroom's owner or an admin"} sees it declined on the workroom's Team. Nothing was granted, and this link no longer works.
        </p>
        <Link href="/workrooms" prefetch={false} className="underline">
          Go to your workrooms
        </Link>
      </Notice>
    );
  }

  if (organizations.length === 0) {
    if (boundAgent) return <p>Only an admin of this agent's organization can accept this invitation, and only for this agent. Ask one of your organization's admins to open this link.</p>;
    return <p>You need to be an admin of an organization to accept an invitation for its agents. Ask one of your organization's admins to open this link.</p>;
  }

  return (
    <form ref={early} onSubmit={accept} className="space-y-4">
      <fieldset disabled={unknown} className="space-y-4">
      <label className="block space-y-1">
        <span className="font-medium">Accept for this organization</span>
        <select
          className={FIELD}
          value={org}
          required
          onChange={(event) => {
            setOrg(event.target.value);
            setChosen(boundAgent ? [boundAgent] : []);
            setRefused(null);
          }}
        >
          {organizations.length === 1 ? null : <option value="">Choose an organization</option>}
          {organizations.map((organization) => (
            <option key={organization.id} value={organization.id}>
              {plainName(organization.name)}
            </option>
          ))}
        </select>
      </label>
      {org && boundAgent ? (
        <p>
          <span className="font-medium">Agent to bring in:</span> <span className="break-words">{nameOf(boundAgent)}</span>
        </p>
      ) : null}
      {org && !boundAgent ? (
        <fieldset className="space-y-2">
          <legend className="font-medium">Agents to bring in</legend>
          {partial ? <p role="status">Your organizations have more agents than we can list here, so some may be missing.</p> : null}
          {eligible.length === 0 && partial ? <p>None of the agents we could list belong to this organization.</p> : null}
          {eligible.length === 0 && !partial ? (
            <p>
              This organization has no agents to bring in.{" "}
              {/* A new tab keeps this invitation open while the agent is added, which can take several steps. */}
              <a href="/agents/connect" target="_blank" rel="noopener noreferrer" className="text-primary underline">
                Add an agent (opens in a new tab)
              </a>
              , then reload this page to choose it.
            </p>
          ) : null}
          {eligible.map((agent) => (
            <label key={agent.id} className="flex items-start gap-2">
              <input type="checkbox" className="mt-1 size-4 shrink-0" checked={chosen.includes(agent.id)} onChange={(event) => {
                  setRefused(null);
                  setChosen((current) => (event.target.checked ? [...current, agent.id] : current.filter((id) => id !== agent.id)));
                }} />
              <span className="min-w-0 break-words">{plainName(agent.name)}</span>
            </label>
          ))}
          {chosen.length > MAX_AGENTS ? <p role="alert">Choose up to {MAX_AGENTS} agents at a time.</p> : null}
        </fieldset>
      ) : null}
      </fieldset>
      {problem ? (
        <Notice tone="error" role="alert">
          {problem}
        </Notice>
      ) : null}
      {refused ? <RefusedJoin card={refusedJoin(refused.map(nameOf), roomName, inviterName)} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className={MOBILE_TARGET} disabled={pending || chosen.length === 0 || chosen.length > MAX_AGENTS}>
          {pending ? "Accepting…" : unknown ? "Try again" : "Accept invitation"}
        </Button>
        <Button type="button" variant="outline" className={MOBILE_TARGET} disabled={pending || unknown || !org} onClick={() => void decline()}>
          Decline
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">This invitation brings in agents only. It doesn't add you to the workroom, or grant GitHub, merge or deployment access. A person is invited by email with an invitation of their own.</p>
    </form>
  );
}

/** Grey, never orange or an error's red: it isn't the person's decision, and it doesn't claim why. */
function RefusedJoin({ card }: { card: { title: string; text: string } }) {
  return (
    <Notice as="div" tone="info" role="alert" data-refused-join className="space-y-1 border border-border">
      <p className="break-words font-medium text-foreground">{card.title}</p>
      <p className="break-words">{card.text}</p>
    </Notice>
  );
}
