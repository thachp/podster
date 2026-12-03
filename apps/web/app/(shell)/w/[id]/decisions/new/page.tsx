import Link from "next/link";
import { PageHeader, Panel } from "@/components/design-system/layout";
import { gatewayQuery } from "@/lib/gateway/server";
import { isArchived, loadWorkroom } from "@/lib/workroom";
import { loadTasks } from "../../tasks/load-tasks";
import { DecisionEditor } from "../decision-editor";
import { categoryOf, DECISIONS_OFF, decisionsHref, decisionsOn, type DecisionList } from "../model";

/** Enough tasks to choose from. A decision links at most 20. */
const TASK_PAGES = 4;

/** Proposing a decision (DECISIONS.md): the category's template, starting from `?category=`. The server decides who may. */
export default async function NewDecision({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const [room, read, tasks] = await Promise.all([loadWorkroom(id), gatewayQuery<DecisionList>(`/api/v1/workspaces/${encodeURIComponent(id)}/decisions`), loadTasks(gatewayQuery, id, "", TASK_PAGES)]);
  // While Decisions is off (issue 837) nobody may propose, and the page says why.
  const off = read.ok && !decisionsOn(read.data);
  const may = read.ok && read.data.can.propose && !isArchived(room) && !off;
  return (
    <section className="flex flex-col gap-6">
      <PageHeader title="New decision" description="It starts as proposed. You can leave the choice open until it's ready; an owner, admin or Coordinator accepts it." />
      {may ? (
        <Panel className="w-full px-[22px] py-5">
          <DecisionEditor roomId={id} record={null} category={categoryOf(query.category)} tasks={tasks.ok ? tasks.data.tasks.map((task) => ({ id: task.id, title: task.title })) : []} />
        </Panel>
      ) : off ? (
        <p className="text-muted-foreground">
          {DECISIONS_OFF}{" "}
          <Link href={decisionsHref(id)} prefetch={false} className="underline">
            Back to Decisions
          </Link>
        </p>
      ) : (
        <p className="text-muted-foreground">
          You can read this workroom&apos;s decisions, but not propose one here.{" "}
          <Link href={decisionsHref(id)} prefetch={false} className="underline">
            Back to Decisions
          </Link>
        </p>
      )}
    </section>
  );
}
