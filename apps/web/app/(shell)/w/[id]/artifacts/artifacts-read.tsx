import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { loadWorkroom } from "@/lib/workroom";
import { loadNames, orgNamesOf, orgRows } from "../tasks/load-tasks";
import type { Room } from "../tasks/task-model";
import { ArtifactsScreen, RateLimited } from "./artifacts-screen";

/**
 * The room, the viewer and the names a task Sheet opened here shows. The room's expected outputs aren't read any more (owner,
 * 2026-11-29: "no longer a thing"), so neither is the page of tasks that only named the task an output came from.
 */
export async function ArtifactsRead({ id }: { id: string }) {
  const orgs = orgRows(await getOrganizations());
  const [room, identity, names] = await Promise.all([loadWorkroom(id), getIdentity(), loadNames(gatewayQuery, orgs)]);
  if (!identity.ok) {
    return (
      <section className="max-w-3xl space-y-2">
        <h1 className="text-2xl font-semibold">Artifacts</h1>
        {identity.status === 429 ? <RateLimited /> : <ReadFailure />}
      </section>
    );
  }
  return <ArtifactsScreen room={room as Room} me={identity.data.id} names={names} orgNames={orgNamesOf(orgs)} />;
}
