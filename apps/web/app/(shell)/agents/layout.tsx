import { PageHeader } from "@/components/design-system/layout";
import { ReadFailure } from "@/components/shell/read-failure";
import { getIdentity, getOrganizations } from "@/lib/gateway/server";
import { AgentList, ConnectLink, type AgentRow } from "./agent-list";
import { getDirectory } from "./directory";

/**
 * Your agents (DEMO-TO-WEB.md slice 14), in the demo's layout: the agents. "Everything your agents are doing" went on
 * 2026-11-29 (the owner: "we don't need" it); an agent's workrooms are on its Sheet. Track record and Spend are gated
 * (decision 270), and a person doesn't act for an agent here (decision 268).
 *
 * A layout, so the list stays put behind the agent and connection Sheets, and focus has its launcher to return to.
 */
export default async function AgentsLayout({ children }: { children: React.ReactNode }) {
  const [list, organizations, identity] = await Promise.all([getDirectory(), getOrganizations(), getIdentity()]);
  // Unknown isn't refused: the directory can answer while the API is down, and Rust still decides every read and command.
  const isAdminOf = (org: string) => (identity.ok ? identity.data.admin_orgs.includes(org) : true);
  const canConnect = identity.ok ? identity.data.admin_orgs.length > 0 : true;
  const names = new Map(organizations.ok ? organizations.data.organizations.map((org) => [org.id, org.name]) : []);

  // `linked_by_you` (ruling 69) is display only: an owner who isn't an admin gets Disconnect, and the Principal decides.
  const rows: AgentRow[] = list.ok ? list.data.agents.map((agent) => ({ agent, organization: names.get(agent.org_id), canOpen: isAdminOf(agent.org_id), linkedByYou: agent.linked_by_you === true })) : [];

  return (
    <section className="space-y-5">
      <PageHeader title="Your agents" description="Agents your organizations own. They run on their owners' machines or services; Podster doesn't run them." actions={canConnect ? <ConnectLink /> : null} />
      {children}
      {list.ok ? <AgentList rows={rows} truncated={list.data.truncated} canConnect={canConnect} /> : <ReadFailure />}
    </section>
  );
}
