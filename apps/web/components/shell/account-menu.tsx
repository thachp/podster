"use client";

import { Bell, Building2, ChevronsUpDown, Keyboard, LogOut, MessagesSquare, User } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Avatar } from "@/components/design-system/bits";
import { Popover, PopoverClose } from "@/components/design-system/popover";
import { plainName } from "@/components/agent-content/text";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { forgetToken } from "@/lib/join-token";
import { useSwitchOrg } from "./switch-org";
import { scopeName } from "./workroom-menu";

export type AccountMenuProps = {
  name: string;
  email: string;
  /** The person's organizations from the shell's `/api/orgs` read, with which one is Personal. */
  organizations: { id: string; name: string; personal: boolean }[];
  currentOrg: string | null;
};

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
  const switchTo = useSwitchOrg();
  const { isMobile } = useSidebar();
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);

  function switchOrg(id: string) {
    setOpen(false);
    // The page reads again under it, so Organization shows the one switched to.
    switchTo(id);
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
                <span className="truncate text-xs text-muted-foreground">{current ? scopeName(current) : email}</span>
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
                {/* Personal first, then each team in the gateway's order, as the workroom switcher lists them. */}
                {[...organizations.filter((org) => org.personal), ...organizations.filter((org) => !org.personal)].map((org) => (
                  <button key={org.id} type="button" className={ITEM} aria-pressed={org.id === current?.id} onClick={() => org.id !== current?.id && switchOrg(org.id)}>
                    <span className="min-w-0 flex-1 truncate">{scopeName(org)}</span>
                    {org.id === current?.id ? <span className="text-xs text-muted-foreground">Current</span> : null}
                  </button>
                ))}
              </div>
            ) : null}
            <div className="flex flex-col gap-0.5 border-t border-border pt-1.5">
              <MenuLink href="/account" icon={<User aria-hidden />} label="Account" />
              <MenuLink href="/organization" icon={<Building2 aria-hidden />} label="Organization" />
              <MenuLink href="/notifications" icon={<Bell aria-hidden />} label="Notifications" />
              <MenuLink href="/account/connect" icon={<MessagesSquare aria-hidden />} label="Connect your chat" />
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
