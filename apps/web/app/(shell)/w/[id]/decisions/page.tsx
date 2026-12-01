import Link from "next/link";
import { Plus } from "lucide-react";
import { Button } from "@/components/design-system/button";
import { EmptyState, PageHeader, Panel } from "@/components/design-system/layout";
import { plainLine } from "@/components/agent-content/text";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery } from "@/lib/gateway/server";
import { isArchived, loadWorkroom } from "@/lib/workroom";
import { StatusBadge } from "./decision-view";
import { CATEGORY_LABELS, dateOf, decisionHref, decisionsHref, type DecisionList } from "./model";

/**
 * Decisions (issue 797, DECISIONS.md): the room's decision log, between Brief and Board. Brief says what the room is building;
 * this says why it chose what it chose. Anyone in the room reads it, as they read the Brief. Proposing is offered to those the
 * server says may propose, and never in an archived room. The demo has no decision log yet, so this follows Brief's layout.
 */
export default async function Decisions({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [room, read] = await Promise.all([loadWorkroom(id), gatewayQuery<DecisionList>(`/api/v1/workspaces/${encodeURIComponent(id)}/decisions`)]);
  const archived = isArchived(room);
  const mayPropose = read.ok && read.data.can.propose && !archived;
  const propose = mayPropose ? (
    <Button asChild>
      <Link href={`${decisionsHref(id)}/new`} prefetch={false}>
        <Plus aria-hidden />
        New decision
      </Link>
    </Button>
  ) : null;
  return (
    <section className="flex flex-col gap-6">
      <PageHeader title="Decisions" description="Why this workroom chose what it chose: architecture ADRs, product and delivery decisions. Everyone in it can read them." actions={propose} />
      {!read.ok ? (
        <ReadFailure />
      ) : read.data.decisions.length === 0 ? (
        <EmptyState action={propose}>
          <p className="font-medium text-foreground">No decisions yet.</p>
          <p>Record a choice once it&apos;s worth remembering why: what was decided, what else was considered, and what it costs.</p>
        </EmptyState>
      ) : (
        <Panel className="px-2 py-1">
          <ul aria-label="Decisions" className="flex flex-col">
            {read.data.decisions.map((decision) => (
              <li key={decision.id} className="border-b border-border last:border-b-0">
                <Link href={decisionHref(id, decision.id)} prefetch={false} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 rounded-md px-3 py-3 outline-none hover:bg-sunk focus-visible:ring-[3px] focus-visible:ring-ring/50 md:grid-cols-[6.5rem_minmax(0,1fr)_7rem_auto_6rem]">
                  <span className="font-mono text-[13px] text-muted-foreground">{decision.key}</span>
                  <span className="min-w-0 truncate font-medium max-md:col-span-2 max-md:row-start-2">{plainLine(decision.title)}</span>
                  <span className="text-sm text-muted-foreground max-md:hidden">{CATEGORY_LABELS[decision.category]}</span>
                  <StatusBadge status={decision.status} />
                  <span className="text-sm text-faint max-md:hidden">{dateOf(decision.updated_at)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {archived ? <p className="text-[13px] text-faint">This workroom is archived. Its decisions stay readable, and nothing can change until it&apos;s brought back.</p> : null}
    </section>
  );
}
