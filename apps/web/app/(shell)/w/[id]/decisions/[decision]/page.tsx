import Link from "next/link";
import { Notice, PageHeader } from "@/components/design-system/layout";
import { plainLine } from "@/components/agent-content/text";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { isArchived, loadWorkroom } from "@/lib/workroom";
import { kindOf, nameOf } from "../../tasks/task-model";
import { loadNames, loadTasks, orgRows } from "../../tasks/load-tasks";
import { DecisionView } from "../decision-view";
import { DECISIONS_OFF, decisionsHref, decisionsOn, type Decision, type DecisionLink, type DecisionList } from "../model";

const TASK_PAGES = 4;

/**
 * One decision, by its direct link (DECISIONS.md). Anyone in the room reads it; a superseded one stays readable and links its
 * replacement. Editing and status actions show only where the server's `can` says, and Rust decides each request. While the room
 * has Decisions off (issue 837) a direct link still reads the record, says Decisions is off, and offers nothing.
 */
export default async function DecisionPage({ params }: { params: Promise<{ id: string; decision: string }> }) {
  const { id, decision: decisionId } = await params;
  const base = `/api/v1/workspaces/${encodeURIComponent(id)}/decisions`;
  const [room, read, identity] = await Promise.all([loadWorkroom(id), gatewayQuery<Decision>(`${base}/${encodeURIComponent(decisionId)}`), getIdentity()]);
  const back = (
    <Link href={decisionsHref(id)} prefetch={false} className="text-sm underline">
      All decisions
    </Link>
  );
  if (!read.ok) {
    return (
      <section className="flex flex-col gap-6">
        <PageHeader title="Decision" actions={back} />
        {read.status === 404 ? <p className="text-muted-foreground">That decision isn&apos;t in this workroom.</p> : <ReadFailure />}
      </section>
    );
  }
  const decision = read.data;
  const off = !decisionsOn(decision);
  // While Decisions is off the server's `can` is false; the page doesn't offer anything either way.
  const archived = isArchived(room) || off;
  const me = identity.ok ? identity.data.id : "";
  const actors = [decision.author_id, decision.archived_by, ...decision.history.map((change) => change.actor_id)].filter((actor): actor is string => actor !== null);
  // Names only make it readable, so a failure leaves IDs.
  const names = actors.length > 0 ? await loadNames(gatewayQuery, orgRows(await getOrganizations())) : {};
  const actorNames = Object.fromEntries(actors.map((actor) => [actor, nameOf(actor, me, names)]));
  const author = decision.author_id ? { name: actorNames[decision.author_id], kind: kindOf(decision.author_id), viewer: decision.author_id === me } : null;
  // Only someone who may edit or supersede needs the lists to choose from.
  const editable = decision.can.edit && !archived;
  const deciding = decision.can.decide && !archived && (decision.status === "accepted" || decision.status === "deprecated");
  const [tasks, others] = await Promise.all([editable ? loadTasks(gatewayQuery, id, "", TASK_PAGES) : null, deciding ? gatewayQuery<DecisionList>(base) : null]);
  const replacements: DecisionLink[] = others?.ok ? others.data.decisions.map(({ id: other, key, title, status }) => ({ id: other, key, title, status })) : [];
  return (
    <section className="flex flex-col gap-6">
      <PageHeader eyebrow={<span className="font-mono">{decision.key}</span>} title={plainLine(decision.title)} actions={back} />
      {off ? <Notice tone="warning">{DECISIONS_OFF}</Notice> : null}
      <DecisionView roomId={id} decision={decision} author={author} names={actorNames} tasks={tasks?.ok ? tasks.data.tasks.map((task) => ({ id: task.id, title: task.title })) : []} replacements={replacements} archived={archived} />
    </section>
  );
}
