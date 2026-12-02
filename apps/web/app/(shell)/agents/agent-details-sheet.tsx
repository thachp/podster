"use client";

import Link from "next/link";
import { useContext, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { plainName } from "@/components/agent-content/text";
import { SheetHeaderSlot, TargetSheet, type SheetApi } from "@/components/sheet/target-sheet";
import { AccessBody, loadAccess, type Access, type EndedMemory, type RoomContext } from "../w/[id]/team/access-sheet";
import { orgNameOf } from "../w/[id]/team/model";
import { AgentDetails, AgentSettings, loadAgent, type AgentDetail } from "./agent-sheet";
import { profilePath, type AgentConnection } from "./model";

/**
 * What one agent's Sheet shows. From Your agents, `agent` is its organization's whole side. From Team, `access` is the room's
 * side and `settings` the agent's own read when the viewer administers its organization, for its two settings that stay there.
 */
type Details = { agent: AgentDetail | null; access: Access | null; settings?: AgentConnection | null };

type SharedProps = {
  orgNames: Record<string, string>;
  /** What agents say about themselves, from the directory. Null when that read failed, which the Sheet says. */
  descriptions: Record<string, string> | null;
};

/**
 * One agent's details (issue 737), the same Sheet from Your agents and from a room's Team. Who may open it hasn't changed: an
 * admin of the agent's organization from either, and the room's owner and admins from its Team, and anyone else gets the
 * Sheet's one not-found message. From Team it's Manage access (issue 784): the room's access, and for those who administer
 * its organization only Set endpoint and Participation policy beside it. Its activity, workrooms and technical details are
 * on its profile. Its actions that end something are in the overflow menu beside Close, and "Open as page" goes to that
 * profile, which every agent this Sheet opens has: Your agents lists only its organizations', and a room's Team only the
 * room's, which the profile reads again.
 */
export function AgentDetailsSheet({ room, orgNames, descriptions }: SharedProps & { room: RoomContext | null }) {
  // The target this Sheet has just ended in the room, so the reload after it reads as that result and not as a missing agent.
  const ended = useRef<EndedMemory | null>(null);
  const label = (id: string) => plainName(room?.names[id] ?? id);
  return (
    <TargetSheet<Details>
      param="agent"
      size={room ? "permission" : "default"}
      noun={room ? "workroom's access" : "agent"}
      load={async (target, { signal }) => {
        if (!room) {
          const agent = await loadAgent(target, signal);
          return agent && { agent, access: null };
        }
        const { access, connection } = await loadAccess(room.roomId, target, signal, ended.current);
        if (!access) return null;
        // Manage access is the room's access (issue 784): the agent's activity and technical details are on its profile, so
        // none of its organization's other reads are made here.
        return { access, agent: null, settings: connection.ok ? connection.data : null };
      }}
      title={(data) => (data.access ? label(data.access.member.principal_id) : plainName(data.agent?.name ?? ""))}
      description={(data) => (room ? `Workroom: ${plainName(room.roomName)}` : `Organization: ${plainName(orgNames[data.agent?.org_id ?? ""] ?? data.agent?.org_id ?? "")}`)}
      version={(data) => (room ? (data.access?.policyVersion ?? null) : (data.agent?.generation ?? null))}
    >
      {(api) => <DetailsBody api={api} room={room} orgNames={orgNames} descriptions={descriptions} label={label} onEnded={(how) => api.data.access && (ended.current = { target: api.binding.target, how, last: api.data.access })} />}
    </TargetSheet>
  );
}

function DetailsBody({ api, room, orgNames, descriptions, label, onEnded }: SharedProps & { api: SheetApi<Details>; room: RoomContext | null; label: (id: string) => string; onEnded: (how: EndedMemory["how"]) => void }) {
  // The one overflow menu's place: whichever side's actions it holds puts them there.
  const [menuSlot, setMenuSlot] = useState<HTMLElement | null>(null);
  // Beside the title, in the Sheet or on a page.
  const slot = useContext(SheetHeaderSlot)?.actions ?? null;
  const { agent, access, settings } = api.data;
  const header = (
    <>
      <Link href={profilePath(api.binding.target, room?.roomId)} prefetch={false} className="inline-flex min-h-11 items-center rounded-sm text-sm underline underline-offset-4 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-8">
        Open as page
      </Link>
      <span ref={setMenuSlot} className="contents" />
    </>
  );
  const shared = api as SheetApi<unknown>;
  return (
    <>
      {slot ? createPortal(header, slot) : <div className="flex flex-wrap items-center justify-end gap-2">{header}</div>}
      {room && access ? <AccessBody key={access.policyVersion ?? "read-only"} api={shared} data={access} roomId={room.roomId} roomName={room.roomName} viewer={room.viewer} label={label(access.member.principal_id)} orgName={orgNameOf(access.member.org_id, room.orgNames)} onEnded={onEnded} menuSlot={menuSlot} /> : null}
      {room && access && settings && !access.ended ? (
        <div className="space-y-4 border-t pt-5">
          <p className="text-sm text-muted-foreground">Set by its organization&apos;s admins, for every workroom.</p>
          <AgentSettings api={shared} agent={settings} />
        </div>
      ) : null}
      {agent ? <AgentDetails api={shared} agent={agent} organization={orgNames[agent.org_id]} description={descriptions === null ? null : (descriptions[agent.id] ?? "")} menuSlot={menuSlot} /> : null}
    </>
  );
}

/** Your agents' entry: its organizations' agents, which only their admins open. */
export function AgentSheet({ organizations, descriptions }: { organizations: { id: string; name: string }[]; descriptions: Record<string, string> | null }) {
  return <AgentDetailsSheet room={null} orgNames={Object.fromEntries(organizations.map((org) => [org.id, org.name]))} descriptions={descriptions} />;
}

/** Team's entry, Manage access: the same Sheet, with the room's own sections and actions. */
export function AccessSheet(room: RoomContext) {
  return <AgentDetailsSheet room={room} orgNames={room.orgNames} descriptions={null} />;
}
