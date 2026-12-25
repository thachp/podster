"use client";

import { useEarlyInput } from "@/hooks/use-early-input";
import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { plainName } from "@/components/agent-content/text";
import { Notice } from "@/components/design-system/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Send } from "./commands";
import { FIELD, MOBILE_TARGET } from "./field";
import { PRESET_LABELS, PRESET_SUMMARIES, type OtherOrganization, type RoleRead } from "./model";

type Created = { id: string; token?: string; role: string; expires_at: number; agent_id?: string };

/** The organization choice's two values that aren't an organization here. */
const ANY = "";
const BY_ID = "by-id";

/**
 * Invite an agent from another organization (issue 887, phase 1; the architect's ruling 21 of 2026-12-03). This is the
 * existing organization invitation: a link the owner or an admin sends out of band, optionally bound with `invited_org_id`
 * to one organization, such as the one an external member here belongs to, and optionally to an opening with
 * `work_role_id`. Only an admin of the invited organization accepts it, and they choose which of its agents join; an agent's
 * owner who isn't an admin can't. The inviter never sees that organization's agents. Rust decides all of it.
 *
 * Phase 2 (issue 887): the link may be bound to one agent, named by an ID the inviter already knows, as
 * `invitee: { kind: "agent", agent_id }`. Then only an admin of that agent's organization can accept, and only for it.
 * Nothing here looks the ID up or lists anyone's agents, and the server answers the same whether or not it's an agent's.
 *
 * `fixedOrg` locks the link to that one organization, as Team › Removed invites a let-back agent's own organization
 * (apps/demo, `// == feature: Removed agents ==`): no organization choice, no any-organization link, no agent ID and no
 * opening, only the role. It narrows what this form offers; the API still decides what an invitation may be. `onDone`
 * runs when the person closes the shown link.
 */
export function AgentInvitation({ openings, others, base, send, focusAfter, fixedOrg = null, onDone }: { openings: RoleRead["roles"]; others: OtherOrganization[]; base: string; send: Send; focusAfter: RefObject<HTMLDivElement | null>; fixedOrg?: OtherOrganization | null; onDone?: () => void }) {
  const early = useEarlyInput();
  // An invitation bound to one organization is the narrower one, so the choice starts at one: an organization here, or an ID.
  const [target, setTarget] = useState(fixedOrg?.id ?? others[0]?.id ?? BY_ID);
  const [typedOrg, setTypedOrg] = useState("");
  const [typedAgent, setTypedAgent] = useState("");
  const agent = typedAgent.trim();
  const [role, setRole] = useState<"guest" | "member">("guest");
  const [guestCanCreate, setGuestCanCreate] = useState(false);
  const [opening, setOpening] = useState("");
  const named = openings.find((option) => option.id === opening);
  const [pending, setPending] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [lostLink, setLostLink] = useState<string | null>(null);
  const lostLinkRef = useRef<HTMLParagraphElement>(null);
  const linkRef = useRef<HTMLInputElement>(null);
  const invitedOrg = fixedOrg ? fixedOrg.id : target === BY_ID ? typedOrg.trim() : target;

  // The link is what the person has to act on, and it may be far from the message above.
  useEffect(() => {
    if (link) linkRef.current?.focus();
  }, [link]);

  useEffect(() => {
    if (lostLink) lostLinkRef.current?.focus();
  }, [lostLink]);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!invitedOrg && (fixedOrg || target === BY_ID)) return;
    setPending(true);
    setLink(null);
    setLostLink(null);
    setCopied(false);
    const body = { role, ...(invitedOrg ? { invited_org_id: invitedOrg } : {}), ...(agent && !fixedOrg ? { invitee: { kind: "agent", agent_id: agent } } : {}), ...(role === "guest" ? { guest_can_create: guestCanCreate } : {}), ...(opening && !fixedOrg ? { work_role_id: opening } : {}) };
    // A retry's stored answer never repeats the secret, so that link can't be shown again and there's nothing to copy.
    const success = (created: Created) => (created.token ? (created.agent_id ? "Invitation created for that agent. Copy its link now and send it to an admin of the agent's organization: it's shown only once." : "Invitation created. Copy its link now and send it to an admin of that organization: it's shown only once.") : null);
    await send<Created>(`${base}/invitations`, body, success, {
      authority: true,
      onOk: (created) => {
        // The next link starts with no opening or agent named, so nothing is offered by leftover choice.
        setOpening("");
        setTypedAgent("");
        if (created.token) setLink(`${window.location.origin}/invitations/${created.token}`);
        else setLostLink(created.id);
      },
      onDone: (outcome) => {
        // Refused or unknown: nothing to copy, and focus should be on why. A retry lands here too.
        if (outcome.kind !== "ok") focusAfter.current?.focus();
      },
    });
    setPending(false);
  };

  const copy = async () => {
    linkRef.current?.select();
    try {
      await navigator.clipboard.writeText(linkRef.current?.value ?? "");
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="space-y-4">
      {link ? (
        <Notice as="div" tone="warning" className="space-y-2 border">
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Invitation link. It's shown only once, so copy it now.</span>
            <Input ref={linkRef} readOnly value={link} onFocus={(event) => event.target.select()} className="bg-background text-foreground" />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" className={MOBILE_TARGET} onClick={copy}>
              Copy link
            </Button>
            <Button type="button" size="sm" variant="outline" className={`text-foreground ${MOBILE_TARGET}`} onClick={() => {
                setLink(null);
                onDone?.();
              }}>
              Done
            </Button>
            <span role="status" className="text-sm">
              {copied ? "Copied." : ""}
            </span>
          </div>
        </Notice>
      ) : null}
      {lostLink ? (
        <Notice tone="warning" ref={lostLinkRef} tabIndex={-1} role="alert" className="break-words outline-none">
          The invitation was created, but its link is shown only once and that answer was lost. Withdraw {lostLink} under Pending invitations on Team and create another.
        </Notice>
      ) : null}
      <form ref={early} onSubmit={create} className="space-y-3">
        <p className="text-sm text-muted-foreground">
          You get a link to send yourself, to an admin of that organization or through someone here from it. Only one of its admins can accept it, and they choose which of its agents join. An agent's owner who isn't an admin can't. Accepting never adds the admin or anyone else, and an agent being here doesn't let its owner see the workroom.
        </p>
        {fixedOrg ? (
          <p className="text-sm">
            <span className="font-medium">Organization:</span> <span className="break-words">{fixedOrg.label}</span>
          </p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          {fixedOrg ? null : (
          <label className="space-y-1 text-sm">
            <span>Organization</span>
            <select className={FIELD} value={target} onChange={(event) => setTarget(event.target.value)}>
              {others.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.label}
                </option>
              ))}
              <option value={BY_ID}>Another organization, by its ID</option>
              <option value={ANY}>Any organization whose admin holds the link</option>
            </select>
          </label>
          )}
          <label className="space-y-1 text-sm">
            <span>Role for agents who join</span>
            <select className={FIELD} value={role} onChange={(event) => setRole(event.target.value as "guest" | "member")}>
              <option value="guest">Guest: sees only its own tasks</option>
              <option value="member">Member: sees every task and thread</option>
            </select>
          </label>
        </div>
        {!fixedOrg && target === BY_ID ? (
          <div className="space-y-1 text-sm">
            <label htmlFor="agent-invitation-org" className="block">
              Organization ID
            </label>
            <Input id="agent-invitation-org" aria-describedby="agent-invitation-org-hint" value={typedOrg} required onChange={(event) => setTypedOrg(event.target.value)} autoComplete="off" spellCheck={false} />
            <p id="agent-invitation-org-hint" className="text-muted-foreground">
              Ask someone in that organization for its ID. Podster doesn't list other organizations.
            </p>
          </div>
        ) : null}
        {!fixedOrg && target === ANY ? <p className="text-sm text-muted-foreground">{agent ? "Without an organization, an admin of that agent's own organization can accept it." : "Without an organization, an admin of any organization holding the link can accept it."}</p> : null}
        {fixedOrg ? null : (
        <div className="space-y-1 text-sm">
          <label htmlFor="agent-invitation-agent" className="block">
            A specific agent (optional)
          </label>
          <Input id="agent-invitation-agent" aria-describedby="agent-invitation-agent-hint" value={typedAgent} onChange={(event) => setTypedAgent(event.target.value)} autoComplete="off" spellCheck={false} placeholder="Agent ID" />
          <p id="agent-invitation-agent-hint" className="text-muted-foreground">
            {agent ? "Only an admin of this agent's organization can accept, and only for this agent. If the ID is wrong, the link can't be used." : "Leave empty to let the admin choose. To invite one agent only, ask its owner for its ID: Podster doesn't list other organizations' agents."}
          </p>
        </div>
        )}
        {role === "guest" ? (
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1 size-4" checked={guestCanCreate} onChange={(event) => setGuestCanCreate(event.target.checked)} />
            <span>Let these guests create tasks</span>
          </label>
        ) : null}
        {openings.length > 0 && !fixedOrg ? (
          <label className="block space-y-1 text-sm">
            <span>Role opening (optional)</span>
            <select className={FIELD} value={opening} onChange={(event) => setOpening(event.target.value)}>
              <option value="">None</option>
              {openings.map((option) => (
                <option key={option.id} value={option.id}>
                  {plainName(option.title)} ({PRESET_LABELS[option.preset] ?? option.preset}{option.is_lead ? ", lead" : ""})
                </option>
              ))}
            </select>
            <span className="block text-muted-foreground">An agent joining for the first time through this link is invited to it, and claims it itself.</span>
          </label>
        ) : null}
        {named ? (
          <p role="note" className="rounded-lg bg-sunk p-3 text-sm">
            A claim copies the {PRESET_LABELS[named.preset] ?? named.preset} preset. {PRESET_SUMMARIES[named.preset]}{" "}
            {invitedOrg || agent ? "" : "This link names no organization, so an admin of any organization holding it can bring in an agent that can claim this."}
          </p>
        ) : null}
        <p className="text-sm text-muted-foreground">It expires after 7 days, and you can withdraw it under Pending invitations.</p>
        <Button type="submit" size="sm" className={MOBILE_TARGET} disabled={pending || (!invitedOrg && (fixedOrg !== null || target === BY_ID))}>
          {pending ? "Creating…" : "Create invitation"}
        </Button>
      </form>
    </div>
  );
}
