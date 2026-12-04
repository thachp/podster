import { ReadFailure } from "@/components/shell/read-failure";
import { ReportRoom } from "@/components/shell/shell-room";
import { todayRoomOf } from "@/components/shell/nav";
import { gatewayQuery, getIdentity, getOrganizations, getRoomList } from "@/lib/gateway/server";
import { canManageWorkroom, peekWorkroom } from "@/lib/workroom";
import { loadNames, orgNamesOf, orgRows } from "../w/[id]/tasks/load-tasks";
import { AttentionScreen } from "./attention-screen";
import { loadAttention } from "./load-attention";

type Search = Record<string, string | string[] | undefined>;

/** The room listing is the shell's own cached read, which the Sidebar's card makes outside a room, so it counts once. */
const query = (<T,>(path: string) => (path === "/api/v1/workspaces" ? getRoomList() : gatewayQuery<T>(path))) as typeof gatewayQuery;

/**
 * Today, still at `/attention` (decision 261). `?room=` scopes it to a room, as ⌘K's "Today in this workroom" links it; the Sidebar's Today opens it unscoped. The room's
 * read is the one the shell's Sidebar makes, shared for the render; anything but success leaves Today unscoped, so a link
 * naming a room the person can't see shows nothing about it.
 */
export default async function Attention({ searchParams }: { searchParams?: Promise<Search> } = {}) {
  const search = (await searchParams) ?? {};
  const asked = todayRoomOf("/attention", new URLSearchParams(typeof search.room === "string" ? { room: search.room } : {}));
  const identity = await getIdentity();
  // Without knowing who's looking, an empty queue would be a false answer.
  if (!identity.ok) return <ReadFailure />;
  const orgs = orgRows(await getOrganizations());
  const room = asked ? await peekWorkroom(asked) : null;
  const [attention, names] = await Promise.all([loadAttention(query, identity.data.id, { room: room?.id ?? null, managed: room ? { id: room.id, canManage: canManageWorkroom(room) } : null }), loadNames(gatewayQuery, orgs)]);
  return (
    <>
      {room ? <ReportRoom id={room.id} name={room.name} canManage={canManageWorkroom(room)} decisionsOn={room.decisions_enabled !== false} shipOn={room.ship_enabled !== false} /> : null}
      <AttentionScreen attention={attention} me={identity.data.id} names={names} orgNames={orgNamesOf(orgs)} room={room ? { id: room.id, name: room.name, canManage: canManageWorkroom(room) } : null} />
    </>
  );
}
