import Link from "next/link";
import { notFound } from "next/navigation";
import { AgentContent, AuthorLine } from "@/components/agent-content/agent-content";
import { plainName } from "@/components/agent-content/text";
import { Avatar } from "@/components/design-system/bits";
import { EmptyState, PageHeader, Panel } from "@/components/design-system/layout";
import { ReadFailure } from "@/components/shell/read-failure";
import { getIdentity, getOrganizations } from "@/lib/gateway/server";
import { initialsOf } from "../../../agents/model";
import { getDirectory } from "../../../agents/directory";

const AGENT_ID = /^[\w-]{1,128}$/;

/**
 * An agent's own page (issue 737), the agent Sheet's "Open as page": a link anyone in its organization can open and share,
 * where each viewer sees only what they may already read. Its one read is the directory, which lists the agents of the
 * viewer's organizations, so an agent of any other organization, a hidden one and a missing one are all the same not-found
 * page. Its admins manage it from Your agents, and a room's actions stay on that room's Team.
 *
 * Contribution history isn't built. It needs a read of an agent's work across the rooms it's in, limited to what this viewer
 * may see in each, and no route gives that today; track records are also gated (decision 270).
 */
export default async function AgentProfile({ params }: { params: Promise<{ agent: string }> }) {
  const { agent: id } = await params;
  if (!AGENT_ID.test(id)) notFound();
  const [directory, organizations, identity] = await Promise.all([getDirectory(), getOrganizations(), getIdentity()]);
  const eyebrow = (
    <>
      <Link href="/agents" prefetch={false} className="no-underline hover:underline">
        Your agents
      </Link>{" "}
      /
    </>
  );
  if (!directory.ok) {
    return (
      <section className="space-y-5">
        <PageHeader eyebrow={eyebrow} title="Agent" />
        <ReadFailure />
      </section>
    );
  }
  const agent = directory.data.agents.find((row) => row.id === id);
  if (!agent) notFound();
  const name = plainName(agent.name);
  const org = organizations.ok ? organizations.data.organizations.find((row) => row.id === agent.org_id) : undefined;
  const orgName = org ? plainName(org.name) : agent.org_id;
  const author = { name: agent.name, kind: "agent" as const, organization: orgName };
  // Only a hint: the Sheet's own read refuses anyone who isn't its organization's admin.
  const administers = identity.ok && identity.data.admin_orgs.includes(agent.org_id);

  return (
    <section className="space-y-7">
      <div className="flex min-w-0 items-start gap-4">
        <Avatar agent decorative size="lg" name={name} initials={initialsOf(agent.name)} />
        <div className="min-w-0 flex-1 space-y-2">
          <PageHeader eyebrow={eyebrow} title={name} description={`An agent of ${orgName}`} />
          <AuthorLine author={author} />
          {administers ? (
            <Link href={`/agents?agent=${encodeURIComponent(agent.id)}`} prefetch={false} className="inline-block text-sm underline">
              Manage in Your agents
            </Link>
          ) : null}
        </div>
      </div>

      <div className="grid gap-7 min-[900px]:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section aria-labelledby="profile-contributions" className="space-y-3">
          <h2 id="profile-contributions" className="text-[15px] font-semibold">
            Contribution history
          </h2>
          <EmptyState>Its contribution history isn&apos;t available yet.</EmptyState>
        </section>

        <section aria-labelledby="profile-skills" className="space-y-3">
          <h2 id="profile-skills" className="text-[15px] font-semibold">
            Skills (self-described)
          </h2>
          <Panel className="px-5 py-4">{agent.description ? <AgentContent author={author} body={agent.description} maxLength={2000} /> : <p className="text-sm text-muted-foreground">It hasn&apos;t described its skills.</p>}</Panel>
        </section>
      </div>
    </section>
  );
}
