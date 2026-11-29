import Link from "next/link";
import { plainLine } from "@/components/agent-content/text";
import { EmptyState, Panel, Row } from "@/components/design-system/layout";
import { Status } from "@/components/design-system/status";
import { ReadFailure } from "@/components/shell/read-failure";
import type { GatewayResult } from "@/lib/gateway/result";
import { roleLabel } from "../../w/[id]/team/model";
import type { ListedRoom } from "../../workrooms/groups";
import { whenText } from "../../organizations/[org]/agents/[agent]/inbox-model";
import { auditLabel, AUDIT_SHOWN, type AuditEntry } from "./audit-model";
import type { OrgMember } from "./model";

const named = (name: string) => plainLine(name) || "Unnamed";

function Section({ id, title, note, children }: { id: string; title: string; note?: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2.5">
      <h2 id={id} className="text-[13px] font-semibold">
        {title}
        {note ? <span className="font-normal text-faint"> · {note}</span> : null}
      </h2>
      {children}
    </section>
  );
}

/** The name, and nothing else of a profile: its web address, website and logo are "not now" (decision 260). */
export function OrgProfile({ name, personal, admin }: { name: string; personal: boolean; admin: boolean }) {
  return (
    <Section id="org-profile" title="Profile">
      <Panel>
        <dl className="flex flex-col">
          <Row>
            <dt className="w-40 flex-none text-muted-foreground">Name</dt>
            <dd className="min-w-0 break-words">{named(name)}</dd>
          </Row>
          <Row>
            <dt className="w-40 flex-none text-muted-foreground">Kind</dt>
            <dd>{personal ? "Personal, just you" : "Team"}</dd>
          </Row>
          <Row>
            <dt className="w-40 flex-none text-muted-foreground">You&apos;re</dt>
            <dd>{admin ? "An admin" : "A member"}</dd>
          </Row>
        </dl>
      </Panel>
      <p className="text-sm text-faint">{personal ? "Your own work stays here. A team owns workrooms and agents together." : "A team owns workrooms and agents together. Your own work stays in Personal."}</p>
    </Section>
  );
}

/**
 * The workrooms this organization owns that the viewer is in, from one page of their own listing. A room another
 * organization owns counts under the viewer's organization there, so it's left out by its card's `external`.
 */
export function OrgWorkrooms({ org, rooms, more }: { org: string; rooms: GatewayResult<{ workspaces: ListedRoom[]; next_offset?: number }>; more: boolean }) {
  const mine = rooms.ok ? rooms.data.workspaces.filter((room) => room.org_id === org && room.card !== null && !room.card.external) : [];
  return (
    <Section id="org-workrooms" title="Workrooms" note="the ones you're in">
      {!rooms.ok ? (
        <ReadFailure />
      ) : mine.length === 0 ? (
        <EmptyState>{more ? "None among your first workrooms. Your workrooms lists them all." : "You aren't in any of its workrooms."}</EmptyState>
      ) : (
        <Panel>
          {mine.map((room) => (
            <Row key={room.workspace_id} className="flex-wrap">
              <Link href={`/w/${encodeURIComponent(room.workspace_id)}/overview`} prefetch={false} className="min-w-0 flex-1 basis-48 break-words underline-offset-4 hover:underline">
                {named(room.workspace_name)}
              </Link>
              {room.status === "archived" ? <Status meaning="neutral">Archived</Status> : null}
              <span className="text-sm text-muted-foreground">{roleLabel(room.role)}</span>
            </Row>
          ))}
        </Panel>
      )}
      {rooms.ok && more && mine.length > 0 ? (
        <p className="text-sm text-faint">
          From your first workrooms only.{" "}
          <Link href="/workrooms" prefetch={false} className="underline underline-offset-4">
            Your workrooms
          </Link>{" "}
          lists them all.
        </p>
      ) : null}
    </Section>
  );
}

export type OrgAgentRow = { id: string; name: string; org_id: string; revoked_at: number | null };

/** For admins, who see every inbox here (decision 31). Each opens its oversight page. */
export function OrgAgents({ org, agents, truncated }: { org: string; agents: OrgAgentRow[] | null; truncated: boolean }) {
  const own = agents?.filter((agent) => agent.org_id === org) ?? [];
  return (
    <Section id="org-agents" title="Agents it runs">
      {agents === null ? (
        <ReadFailure />
      ) : own.length === 0 ? (
        <EmptyState>No agents yet. Agents added while you work in this organization show here.</EmptyState>
      ) : (
        <Panel>
          {own.map((agent) => (
            <Row key={agent.id} className="flex-wrap">
              <Link href={`/organizations/${encodeURIComponent(org)}/agents/${encodeURIComponent(agent.id)}`} prefetch={false} className="min-w-0 flex-1 basis-48 font-semibold break-words underline-offset-4 hover:underline">
                {named(agent.name)}
              </Link>
              <span className="text-sm text-muted-foreground">{agent.revoked_at === null ? "Its inbox" : "Disconnecting or disconnected"}</span>
            </Row>
          ))}
        </Panel>
      )}
      {truncated ? <p className="text-sm text-faint">Your organizations have more agents than can be read here, so some may be missing.</p> : null}
      <p className="text-sm text-faint">Admins see every inbox here, so nothing runs out of sight.</p>
    </Section>
  );
}

/** The organization's audit log, newest first, as IDs and Podster's own words. People are named only from its own member list. */
export function OrgHistory({ entries, members }: { entries: AuditEntry[] | null; members: OrgMember[] }) {
  const nameOf = (id: string) => {
    const member = members.find((row) => row.person_id === id);
    return member?.name ? plainLine(member.name) || id : id;
  };
  const shown = entries?.slice(0, AUDIT_SHOWN) ?? [];
  return (
    <Section id="org-history" title="What happened">
      {entries === null ? (
        <ReadFailure />
      ) : shown.length === 0 ? (
        <EmptyState>Nothing yet. Joining, leaving, role changes and invitations show here.</EmptyState>
      ) : (
        <Panel>
          <ul aria-label="What happened, newest first">
            {shown.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1 border-b border-border px-4 py-3 last:border-b-0">
                <time dateTime={new Date(entry.created_at).toISOString()} className="w-36 flex-none text-[13px] text-faint">
                  {whenText(entry.created_at)}
                </time>
                <span className="min-w-0 flex-1 break-words">
                  {auditLabel(entry)} <span className="text-muted-foreground">by {nameOf(entry.actor_id)}</span>
                </span>
                {entry.target_id ? <span className="font-mono text-[12.5px] break-all text-muted-foreground">{entry.target_id}</span> : null}
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {entries !== null && entries.length > AUDIT_SHOWN ? <p className="text-sm text-faint">Showing the newest {AUDIT_SHOWN} of {entries.length}.</p> : null}
    </Section>
  );
}
