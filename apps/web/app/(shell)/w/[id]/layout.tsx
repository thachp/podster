import Link from "next/link";
import { canManageWorkroom, isArchived, loadWorkroom } from "@/lib/workroom";
import { Notice } from "@/components/design-system/layout";
import { ReportRoom } from "@/components/shell/shell-room";
import { RoomVersionScope } from "@/lib/room-version";
import { settingsHref } from "./settings/settings-model";

/** The room's pages are in the Sidebar, under its card, and the top bar's breadcrumb names the room. */
export default async function WorkroomLayout({ params, children }: { params: Promise<{ id: string }>; children: React.ReactNode }) {
  const { id } = await params;
  const room = await loadWorkroom(id);
  const canManage = canManageWorkroom(room);
  return (
    <div className="space-y-4">
      <ReportRoom id={room.id} name={room.name} canManage={canManage} decisionsOn={room.decisions_enabled !== false} shipOn={room.ship_enabled !== false} />
      {isArchived(room) ? (
        <Notice tone="warning">
          This workroom is archived. You can read it, and people and links can still be taken out, but nothing new can happen here.{" "}
          {canManage ? (
            <>
              <Link href={settingsHref(id)} prefetch={false} className="underline">
                Unarchive in Settings
              </Link>{" "}
              to start work again.
            </>
          ) : (
            "Its owner or an admin can bring it back."
          )}
        </Notice>
      ) : null}
      {/* One policy version for every form in the room, so a change of ours doesn't make the next form's stale. */}
      <RoomVersionScope key={room.id}>{children}</RoomVersionScope>
    </div>
  );
}
