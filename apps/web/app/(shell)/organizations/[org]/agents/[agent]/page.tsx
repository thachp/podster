import Link from "next/link";
import { notFound } from "next/navigation";
import { plainLine } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { Notice, PageHeader, Panel, Row } from "@/components/design-system/layout";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getOrganizations } from "@/lib/gateway/server";
import { ControllerWake } from "../../../../agents/agent-wake";
import { ConfiguredModelBody } from "../../../../agents/configured-model";
import { getDirectory } from "../../../../agents/directory";
import { accessLabel, CONNECTION_LABEL, type AgentConnection, type AgentRoom, type InboxPage } from "../../../../agents/model";
import { AGENT_ID, inboxPath, ORG_ID } from "./inbox-model";
import { OrgA2aEndpoint } from "./org-a2a-endpoint";
import { OrgInbox } from "./org-inbox";
import { OrgWake } from "./org-wake";

const named = (name: string) => plainLine(name) || "Unnamed";

/**
 * One agent an organization owns, for its admins (DEMO-TO-WEB.md slice 12, after `apps/demo`'s `orgAgent()` at `efda2c06`):
 * its whole inbox as IDs, with All, Waiting and Handled (decision 31). `getAgent` answers only the organization's admins
 * and the agent itself, so anyone else, an agent of another organization, and an ID that doesn't exist all get the same
 * not-found page. Nothing here acts for the agent: there's no pause, since `disconnectAgent` isn't one, so its connection
 * is managed from Your agents, where that's what it says.
 *
 * Reads: the shell's two, the agent, one page of its inbox, and its workrooms, to name the IDs the inbox shows. When the agent
 * read refuses, the directory, once, to see whether this person linked it.
 */
export default async function OrganizationAgent({ params }: { params: Promise<{ org: string; agent: string }> }) {
  const { org, agent } = await params;
  if (!ORG_ID.test(org) || !AGENT_ID.test(agent)) notFound();
  const [organizations, detail] = await Promise.all([getOrganizations(), gatewayQuery<AgentConnection>(`/api/agents/${encodeURIComponent(agent)}`)]);
  const outage = !detail.ok && (detail.status >= 500 || detail.status === 429);
  if (detail.ok && detail.data.org_id !== org) notFound();
  const owner = organizations.ok ? organizations.data.organizations.find((row) => row.id === org) : undefined;
  const orgName = owner ? named(owner.name) : "Your organization";
  if (!detail.ok && !outage) {
    // Missing, hidden and not allowed look the same. So does an agent asked for under an organization that isn't its own. The
    // one exception is the person who linked it but doesn't administer its organization: the directory says so (ruling 69,
    // display only), and they get its wake address and nothing else (apps/demo's wakeOrgSection for Marco), while their link
    // stands. The agent's Principal still decides every set and clear.
    const directory = await getDirectory();
    const linked = directory.ok ? directory.data.agents.find((row) => row.id === agent && row.org_id === org && row.linked_by_you === true && row.revoked_at === null) : undefined;
    if (!linked) notFound();
    const linkedName = named(linked.name);
    return (
      <section className="flex flex-col gap-6">
        <PageHeader eyebrow={<OrgLink org={org} name={orgName} />} title={linkedName} description={`${orgName} owns it · You linked it`} />
        <div className="flex flex-col gap-2 rounded-lg border p-4">
          <ControllerWake agentId={agent} name={linkedName} organization={owner ? orgName : undefined} heading="h2" />
        </div>
      </section>
    );
  }
  if (!detail.ok) {
    return (
      <section className="flex flex-col gap-6">
        <PageHeader title="Agent" eyebrow={<OrgLink org={org} name={orgName} />} />
        <ReadFailure />
      </section>
    );
  }
  const [inbox, rooms] = await Promise.all([gatewayQuery<InboxPage>(inboxPath(agent, null)), gatewayQuery<{ rooms: AgentRoom[]; truncated: boolean }>(`/api/v1/agents/${encodeURIComponent(agent)}/rooms`)]);
  const name = named(detail.data.name);
  return (
    <section className="flex flex-col gap-6">
      <PageHeader
        eyebrow={<OrgLink org={org} name={orgName} />}
        title={name}
        description={`${orgName} owns it · ${CONNECTION_LABEL[detail.data.status] ? accessLabel(detail.data.status, detail.data.paired) : "Connection unknown"}`}
        actions={
          <Button kind="plain" asChild>
            <Link href={`/agents?agent=${encodeURIComponent(agent)}`} prefetch={false}>
              Manage connection
            </Link>
          </Button>
        }
      />
      <Notice tone="info" as="div" className="flex flex-col gap-1">
        <b className="font-semibold text-foreground">You can see everything this agent receives</b>
        <span>
          {orgName} owns it, and you&apos;re an admin. You can&apos;t answer or act for it, and looking doesn&apos;t mark anything as read. Items show as IDs. Open the workroom to read the message, if you&apos;re a member there.
        </span>
      </Notice>
      {/* Ruling 118: what its Runner says it's set up to use, self-reported, for the organization's admins (apps/demo's cmOrgSection). */}
      <section aria-labelledby="org-agent-model" className="flex flex-col gap-1.5 rounded-lg border p-4">
        <h2 id="org-agent-model" className="font-semibold">
          Configured model (self-reported)
        </h2>
        <ConfiguredModelBody agent={detail.data} name={name} now={Date.now()} />
        <span className="text-xs text-faint">You see it as an admin of {orgName}. Workrooms never do.</span>
      </section>
      {/* Rulings 122 and 124: its A2A endpoint, with token and signing-secret rotation (apps/demo's a2aOrgSection). */}
      {detail.data.a2a_endpoint ? <OrgA2aEndpoint agent={agent} name={name} endpoint={detail.data.a2a_endpoint} active={detail.data.status === "active"} /> : null}
      {/* The architect's ruling of 2026-12-29: its wake address, which its organization's admins read and change (apps/demo's wakeOrgSection). */}
      <OrgWake agent={agent} name={name} organization={orgName} wake={detail.data.wake ?? null} active={detail.data.status === "active"} paired={detail.data.paired === true} />
      {inbox.ok ? <OrgInbox agent={agent} page={inbox.data} /> : <ReadFailure />}
      <section aria-labelledby="org-agent-rooms" className="flex flex-col gap-2.5">
        <h2 id="org-agent-rooms" className="text-[13px] font-semibold">
          Workrooms it&apos;s in <span className="font-normal text-faint">· to match the IDs above</span>
        </h2>
        {!rooms.ok ? (
          <ReadFailure />
        ) : rooms.data.rooms.length === 0 ? (
          <p className="text-muted-foreground">It isn&apos;t in a workroom.</p>
        ) : (
          <Panel>
            {rooms.data.rooms.map((room) => (
              <Row key={room.workspace_id} className="flex-wrap">
                <span className="min-w-0 flex-1 basis-48 break-words">{named(room.workspace_name)}</span>
                <span className="font-mono text-[12.5px] break-all text-muted-foreground">{room.workspace_id}</span>
                <span className="text-sm text-faint">{room.left ? "Left" : room.status === "archived" ? "Archived" : null}</span>
              </Row>
            ))}
          </Panel>
        )}
        {rooms.ok && rooms.data.truncated ? <p className="text-sm text-faint">It&apos;s in more workrooms than this list shows.</p> : null}
      </section>
    </section>
  );
}

function OrgLink({ org, name }: { org: string; name: string }) {
  return (
    <>
      <Link href={`/organization?org=${encodeURIComponent(org)}`} prefetch={false} className="underline-offset-4 hover:underline">
        {name}
      </Link>{" "}
      / Agents
    </>
  );
}
