import { cookies, headers } from "next/headers";
import { AppShell } from "@/components/shell/app-shell";
import { roomPath, todayRoomOf } from "@/components/shell/nav";
import { currentOrgCookie, getIdentity, getOrganizations, requireSession } from "@/lib/gateway/server";
import { canManageWorkroom, peekWorkroom } from "@/lib/workroom";

/** The shadcn Sidebar keeps its open or collapsed state in this cookie. */
const SIDEBAR_COOKIE = "sidebar_state";

export default async function ShellLayout({ children }: { children: React.ReactNode }) {
  const path = (await headers()).get("x-podster-path") ?? "/attention";
  const session = await requireSession(path);
  // Inside a room, the Sidebar names it from the room read its own layout makes. That read is shared for the render, so
  // this spends nothing more.
  // Today scoped to a room reads that room the same way, so the Sidebar shows it on a full load too.
  const [pathname, query = ""] = path.split("?");
  const todayId = todayRoomOf(pathname, new URLSearchParams(query));
  const inRoom = roomPath(pathname) ?? (todayId ? { id: todayId } : null);
  const [identity, organizations, currentOrg, room, jar] = await Promise.all([getIdentity(), getOrganizations(), currentOrgCookie(), inRoom ? peekWorkroom(inRoom.id) : null, cookies()]);
  const staleOrg = organizations.ok && currentOrg !== null && !organizations.data.organizations.some((org) => org.id === currentOrg);
  return (
    <AppShell
      staleOrg={staleOrg}
      // Unknown isn't zero, so a failed read shows no count rather than a false one.
      unread={identity.ok ? identity.data.inbox_unread : null}
      room={room ? { id: room.id, name: room.name, canManage: canManageWorkroom(room) } : null}
      sidebarOpen={jar.get(SIDEBAR_COOKIE)?.value !== "false"}
      account={{
        name: session.user.name,
        email: session.user.email,
        organizations: organizations.ok ? organizations.data.organizations.map(({ id, name }) => ({ id, name })) : [],
        currentOrg: identity.ok ? identity.data.org_id : currentOrg,
      }}
    >
      {children}
    </AppShell>
  );
}
