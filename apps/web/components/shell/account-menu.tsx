"use client";

import { Bell, Building2, ChevronsUpDown, Keyboard, LogOut, MessagesSquare, User } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Avatar } from "@/components/design-system/bits";
import { Popover, PopoverClose } from "@/components/design-system/popover";
import { plainName } from "@/components/agent-content/text";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { ORG_COOKIE } from "@/lib/gateway/forward";
import { forgetToken } from "@/lib/join-token";
import { forgetRoomList } from "./command-palette";

export type AccountMenuProps = {
  name: string;
  email: string;
  organizations: { id: string; name: string }[];
  currentOrg: string | null;
};

const YEAR_SECONDS = 60 * 60 * 24 * 365;

/** Up to two letters from a name, for the avatar. */
export const initialsOf = (name: string) =>
  plainName(name)
    .split(/\s+/)
    .map((word) => [...word][0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();

const ITEM = "flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-foreground outline-none hover:bg-sunk focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-45 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground";

/**
 * Where the menu opens, as the demo places it: to the right of the account button, beside the sidebar and level with the
 * button's bottom, whether the sidebar is full or icons only. 16px clears the sidebar's 8px padding and leaves 8px past its
 * edge. On a phone the sidebar is a sheet with no room beside it, so the menu opens above the button instead.
 */
export const accountMenuPlacement = (isMobile: boolean) =>
  isMobile ? ({ side: "top", align: "start", sideOffset: 6 } as const) : ({ side: "right", align: "end", sideOffset: 16 } as const);

/**
 * Bottom left of every signed-in screen, opening to its right. A Radix Popover (decision in DEMO-TO-WEB.md): Esc and an outside
 * click close it, and focus goes back to the button. Billing joins it only when billing exists.
 */
export function AccountMenu({ name, email, organizations, currentOrg, onShortcuts }: AccountMenuProps & { onShortcuts: () => void }) {
  const router = useRouter();
  const { isMobile } = useSidebar();
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);

  function switchOrg(id: string) {
    // Only a selector: the gateway checks it against the person's memberships on every request.
    const secure = location.protocol === "https:" ? "; secure" : "";
    document.cookie = `${ORG_COOKIE}=${encodeURIComponent(id)}; path=/; max-age=${YEAR_SECONDS}; samesite=lax${secure}`;
    setOpen(false);
    // Another organization has other rooms, so ⌘K asks again.
    forgetRoomList();
    router.refresh();
  }

  async function signOut() {
    setLeaving(true);
    // Whoever uses this tab next shouldn't be offered this person's invitation.
    forgetToken();
    await fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => undefined);
    // A full load, so nothing from this session stays in the router's cache.
    location.assign("/sign-in");
  }

  function shortcuts() {
    setOpen(false);
    // After the menu has closed and put focus back on its button, so closing the list returns focus there.
    requestAnimationFrame(onShortcuts);
  }

  const current = organizations.find((org) => org.id === currentOrg) ?? organizations[0];
  const shown = plainName(name);

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <Popover
          open={open}
          onOpenChange={setOpen}
          label="Account"
          {...accountMenuPlacement(isMobile)}
          // The demo's 268px, narrower than a popover's usual 380px.
          className="w-[min(268px,calc(100vw-32px))]"
          trigger={
            // The visible name stays in the accessible name, so speech control can find it by what it says.
            <SidebarMenuButton size="lg" aria-haspopup="dialog">
              <Avatar name={shown} initials={initialsOf(name)} decorative />
              <span className="sr-only">Account menu: </span>
              <span className="grid min-w-0 flex-1 text-left leading-tight">
                <span className="truncate font-medium">{shown}</span>
                <span className="truncate text-xs text-muted-foreground">{current ? plainName(current.name) : email}</span>
              </span>
              <ChevronsUpDown className="ml-auto size-4" aria-hidden />
            </SidebarMenuButton>
          }
        >
          <div className="-m-2 flex flex-col gap-0.5">
            <div className="flex items-center gap-2.5 px-2.5 pt-1 pb-2">
              <Avatar name={shown} initials={initialsOf(name)} decorative />
              <span className="grid min-w-0 leading-tight">
                <span className="truncate font-medium">{shown}</span>
                <span className="truncate text-xs text-muted-foreground">{email}</span>
              </span>
            </div>
            {organizations.length > 1 ? (
              <div role="group" aria-labelledby="account-menu-orgs" className="flex flex-col gap-0.5 border-t border-border pt-1.5 pb-1">
                <p id="account-menu-orgs" className="px-2.5 py-1 text-xs font-medium tracking-wide text-faint uppercase">
                  Working in
                </p>
                {organizations.map((org) => (
                  <button key={org.id} type="button" className={ITEM} aria-pressed={org.id === current?.id} onClick={() => org.id !== current?.id && switchOrg(org.id)}>
                    <span className="min-w-0 flex-1 truncate">{plainName(org.name)}</span>
                    {org.id === current?.id ? <span className="text-xs text-muted-foreground">Current</span> : null}
                  </button>
                ))}
              </div>
            ) : null}
            <div className="flex flex-col gap-0.5 border-t border-border pt-1.5">
              <MenuLink href="/settings/profile" icon={<User aria-hidden />} label="Account" />
              <MenuLink href="/settings/organization" icon={<Building2 aria-hidden />} label="Organization" />
              <MenuLink href="/settings/notifications" icon={<Bell aria-hidden />} label="Notifications" />
              <MenuLink href="/settings/connect" icon={<MessagesSquare aria-hidden />} label="Connect your chat" />
            </div>
            <button type="button" className={ITEM} onClick={shortcuts}>
              <Keyboard aria-hidden /> Keyboard shortcuts
            </button>
            <div className="mt-1 border-t border-border pt-1.5">
              <button type="button" className={ITEM} disabled={leaving} onClick={() => void signOut()}>
                <LogOut aria-hidden /> Sign out
              </button>
            </div>
          </div>
        </Popover>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function MenuLink({ href, icon, label }: { href: string; icon: React.ReactNode; label: string }) {
  return (
    <PopoverClose asChild>
      <Link href={href} prefetch={false} className={ITEM}>
        {icon}
        {label}
      </Link>
    </PopoverClose>
  );
}
