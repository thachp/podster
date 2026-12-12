"use client";

import { PanelLeft, Search, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { BrandLockup, BrandMark, Kbd } from "@/components/design-system/bits";
import { Count } from "@/components/design-system/status";
import { plainName } from "@/components/agent-content/text";
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem, SidebarProvider, SidebarSeparator, useSidebar } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ORG_COOKIE } from "@/lib/gateway/forward";
import { AccountMenu, type AccountMenuProps } from "./account-menu";
import { useAgentShortcuts, type AgentShortcut } from "./agent-shortcuts";
import { CommandPalette } from "./command-palette";
import { JumpTargetsProvider } from "./jump-targets";
import { crumbsFor, currentItem, GLOBAL_NAV, roomPageOf, roomPath, SIDEBAR, todayRoomOf, visibleRoomPages } from "./nav";
import { FOOTER_LINKS } from "./footer-links";
import { useDesignNav } from "./design-nav";
import { useIdeasNav } from "./ideas-nav";
import { useTestingNav } from "./testing-nav";
import { forgetRoomList, readRooms, seedRoomList, withoutDeleted, type RoomList } from "./room-list";
import { RoomReport, ShipOffRoom, type ShellRoom } from "./shell-room";
import { ShortcutsDialog } from "./shortcuts-dialog";
import { useTodayBadge } from "./today-badge";
import { defaultRoom, LAST_ROOM_COOKIE, type MenuOrg } from "./workroom-menu";
import { WorkroomSwitcher, type SwitcherCard } from "./workroom-switcher";

export type { ShellRoom };

const YEAR_SECONDS = 60 * 60 * 24 * 365;

const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || target.closest('[contenteditable]:not([contenteditable="false"])') !== null || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

export function AppShell({
  account,
  room = null,
  sidebarOpen = true,
  staleOrg = false,
  rooms = null,
  orgs = null,
  lastRoom = null,
  children,
}: {
  account: AccountMenuProps;
  room?: ShellRoom | null;
  /** The person's last choice, from the Sidebar's own cookie, so a collapsed Sidebar stays collapsed across a reload. */
  sidebarOpen?: boolean;
  staleOrg?: boolean;
  /** The shell's own room list, read only outside a room; null when this render didn't read it. */
  rooms?: RoomList | null;
  /** The person's organizations, with which is Personal, from the shell's `/api/orgs` read; null when it failed. */
  orgs?: MenuOrg[] | null;
  /** The last room the person was in, from their own cookie. Only picks among rooms the listing returned. */
  lastRoom?: string | null;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const search = useSearchParams();
  const router = useRouter();
  const [palette, setPalette] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  // Today's count is the person's visible unread notifications, read in the browser after the shell paints (issue 888).
  const badge = useTodayBadge(account.currentOrg);
  // The acting organization's agents, read in the browser after the shell paints, as Your agents lists them (issue 893).
  const agentShortcuts = useAgentShortcuts(account.currentOrg);

  // Links here don't prefetch. Each prefetch renders a page and spends the person's gateway rate limit, and this is on every screen.
  // A session slides forward on this read, and a server render can't pass the new cookie on to the browser.
  useEffect(() => {
    fetch("/api/auth/get-session").catch(() => undefined);
  }, []);

  // Someone who left or was removed may still have that organization selected, and the gateway refuses every room read
  // while they do. Only a server render knows, and only a browser can drop the cookie.
  useEffect(() => {
    if (!staleOrg) return;
    document.cookie = `${ORG_COOKIE}=; path=/; max-age=0`;
    forgetRoomList();
    router.refresh();
  }, [staleOrg, router]);

  // ⌘K anywhere, and ? anywhere a person isn't typing. ⌘B is the Sidebar's own.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        // Over a Sheet or a confirmation, ⌘K waits: two modal dialogs would fight over focus.
        const other = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].some((dialog) => !dialog.matches('[data-slot="command-palette"]'));
        if (other) return;
        setPalette((open) => !open);
        return;
      }
      if (event.key === "?" && !event.metaKey && !event.ctrlKey && !event.altKey && !typing(event.target) && !document.querySelector('[role="dialog"], [role="alertdialog"]')) {
        event.preventDefault();
        setShortcuts(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // The room in the URL decides which room's pages show. Its name and Settings come from the server's read only when it's
  // that room's read, so a stale one can never name another room or offer its Settings.
  // The room's layout reports the room after each navigation; the shell's own read is for the first paint of a full load.
  const [reported, setReported] = useState<ShellRoom | null>(null);
  // Today scoped to a room (`/attention?room=`) is inside that room only once a read of it answered, so a link naming a
  // room the person can't see shows no room at all.
  const todayRoom = todayRoomOf(pathname, search);
  const pathRoom = roomPath(pathname);
  const wanted = pathRoom?.id ?? todayRoom;
  const known = [reported, room].find((candidate) => candidate && wanted !== null && candidate.id === wanted) ?? null;
  const todayInRoom = todayRoom !== null && known !== null;
  const inRoom = pathRoom ?? (todayInRoom ? { id: todayRoom, segment: null } : null);
  // Ideas (issue 919) in the Sidebar: asked from the browser once a room, not on every render.
  const ideasOn = useIdeasNav(inRoom?.id ?? null, pathname);
  const testingOn = useTestingNav(inRoom?.id ?? null, pathname);
  const designOn = useDesignNav(inRoom?.id ?? null, pathname);
  const paletteRoom = inRoom ? { id: inRoom.id, name: known?.name ?? "This workroom", canManage: known?.canManage ?? false, decisionsOn: known?.decisionsOn ?? true, shipOn: known?.shipOn ?? true, ideasOn, testingOn, designOn } : null;
  const openShortcuts = useCallback(() => setShortcuts(true), []);

  // Outside a room the card is a Personal room (owner, 2026-11-29), from the list ⌘K shares. The shell's own read seeds it,
  // so a fresh render asks nothing more; but a client navigation keeps this layout, and its first `rooms` with it, all
  // session, so each time the person comes out of a room the list is asked again once the seed is past ⌘K's minute.
  const [clientRooms, setClientRooms] = useState<RoomList | null>(null);
  const [last, setLast] = useState(lastRoom);
  useEffect(() => {
    if (rooms?.ok) seedRoomList(rooms.rows);
  }, [rooms]);
  const outside = inRoom === null;
  useEffect(() => {
    if (!outside) return;
    let live = true;
    void readRooms().then((read) => live && setClientRooms(read));
    return () => {
      live = false;
    };
  }, [outside, rooms]);
  // Only a room a read answered for is remembered, and only as which one to show first: the listing still decides it's theirs.
  const knownId = known?.id ?? null;
  useEffect(() => {
    if (!knownId) return;
    const secure = location.protocol === "https:" ? "; secure" : "";
    document.cookie = `${LAST_ROOM_COOKIE}=${encodeURIComponent(knownId)}; path=/; max-age=${YEAR_SECONDS}; samesite=lax${secure}`;
    setLast(knownId);
  }, [knownId]);
  // A room deleted here stays out, even in the shell's own read, while the listing catches up (issue 792).
  const list = withoutDeleted(clientRooms ?? rooms);
  const chosen = inRoom || !list?.ok || !orgs ? null : defaultRoom(list.rows, orgs, last);
  const personal = orgs?.find((org) => org.personal) ?? null;
  const card: SwitcherCard = inRoom ? { kind: "room", name: known?.name ?? null } : chosen ? { kind: "room", name: chosen.workspace_name || null } : !orgs ? { kind: "unknown" } : list === null ? { kind: "loading" } : list.ok && personal ? { kind: "empty", personal } : { kind: "unknown" };
  const pagesFor = inRoom ? { href: inRoom.id, segment: inRoom.segment } : chosen ? { href: encodeURIComponent(chosen.workspace_id), segment: null } : null;
  const canStart = card.kind === "empty" && account.currentOrg === card.personal.id;
  const globalItem = currentItem(GLOBAL_NAV, pathname);

  return (
    <TooltipProvider>
      <JumpTargetsProvider>
        <RoomReport value={setReported}>
          <ShipOffRoom value={known?.shipOn === false ? known.id : null}>
          {/* The demo's Sidebar width, 236 px, and its icon width when collapsed. */}
          <SidebarProvider defaultOpen={sidebarOpen} style={{ "--sidebar-width": "236px", "--sidebar-width-icon": "52px" } as React.CSSProperties}>
            <a href="#main-content" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:m-2 focus:rounded-md focus:bg-background focus:p-2">
              Skip to content
            </a>
            <Sidebar collapsible="icon">
              <SidebarHeader>
                <Link href="/attention" prefetch={false} className="flex min-h-9 items-center rounded-md px-2 py-1 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 group-data-[collapsible=icon]:px-[7px]">
                  <BrandLockup className="h-10 group-data-[collapsible=icon]:hidden" />
                  <BrandMark className="hidden group-data-[collapsible=icon]:block" />
                </Link>
              </SidebarHeader>
              <SidebarContent className="gap-0">
                {/* Today first: one item for everything waiting on the person, so it always opens every room's Today. Its count
                    is the person's unread notifications, the same access-checked items Notifications' Unread view shows, never
                    getMe's old inbox count (issue 888). Unknown shows nothing, and so does zero, unless a later page may hold
                    some, which shows a dot. Inside a room, the Today page's
                    own switch narrows it to that room. */}
                <SidebarGroup>
                  <SidebarGroupContent>
                    <nav aria-label="Today">
                      <SidebarMenu>
                        <NavLink item={SIDEBAR.today} href={SIDEBAR.today.href} current={pathname === SIDEBAR.today.href}>
                          {badge !== null && badge.count > 0 ? (
                            <span className="ml-auto group-data-[collapsible=icon]:hidden">
                              <Count value={badge.count} more={badge.more} label={badge.more ? `${badge.count} or more unread` : `${badge.count} unread`} needsYou />
                            </span>
                          ) : badge !== null && badge.more ? (
                            // Nothing on the first page is shown here, but later pages may hold unread items: the demo's
                            // orange needs-you dot, not a number.
                            <span data-slot="count-dot" className="ml-auto grid size-[22px] place-items-center group-data-[collapsible=icon]:hidden">
                              <span aria-hidden className="inline-block size-2 rounded-full bg-need" />
                              <span className="sr-only">Unread notifications</span>
                            </span>
                          ) : null}
                        </NavLink>
                      </SidebarMenu>
                    </nav>
                  </SidebarGroupContent>
                </SidebarGroup>
                <SidebarGroup>
                  <PartLabel id="sidebar-part-workroom">{SIDEBAR.workroom.label}</PartLabel>
                  <SidebarGroupContent className="flex flex-col gap-1">
                    <WorkroomSwitcher card={card} orgs={orgs} currentRoom={inRoom?.id ?? null} currentOrg={account.currentOrg} />
                    {pagesFor || canStart ? (
                      <nav aria-labelledby="sidebar-part-workroom">
                        <SidebarMenu>
                          {pagesFor
                            ? visibleRoomPages(inRoom ? (known?.canManage ?? false) : false, known?.decisionsOn ?? true, known?.shipOn ?? true, ideasOn, testingOn, designOn).map((page) => (
                                <NavLink key={page.segment} item={page} href={`/w/${pagesFor.href}/${page.segment}`} current={inRoom !== null && !todayInRoom && roomPageOf(pagesFor.segment) === page} />
                              ))
                            : <NavLink item={SIDEBAR.workroom.start} href={SIDEBAR.workroom.start.href} current={pathname === SIDEBAR.workroom.start.href} />}
                        </SidebarMenu>
                      </nav>
                    ) : null}
                  </SidebarGroupContent>
                </SidebarGroup>
                <SidebarGroup>
                  <PartLabel id="sidebar-part-agents">{SIDEBAR.agents.label}</PartLabel>
                  <SidebarGroupContent>
                    <nav aria-labelledby="sidebar-part-agents">
                      <SidebarMenu>
                        {SIDEBAR.agents.items.map((item) => (
                          <NavLink key={item.href} item={item} href={item.href} current={globalItem === item} sub={item === SIDEBAR.agents.shortcutsUnder && agentShortcuts.length > 0 ? <AgentShortcuts shortcuts={agentShortcuts} pathname={pathname} /> : null} />
                        ))}
                      </SidebarMenu>
                    </nav>
                  </SidebarGroupContent>
                </SidebarGroup>
              </SidebarContent>
              <SidebarFooter data-testid="sidebar-footer">
                <AccountMenu {...account} onShortcuts={openShortcuts} />
              </SidebarFooter>
            </Sidebar>
            {/* min-w-0, or wide content sets this flex item's width and the page scrolls sideways under the fixed Sidebar. */}
            <div className="relative flex w-full min-w-0 flex-1 flex-col bg-background">
              <TopBar roomName={known?.name ?? null} todayInRoom={todayInRoom} onPalette={() => setPalette(true)} />
              {/* This is the page's <main>. */}
              <main id="main-content" tabIndex={-1} className="min-w-0 flex-1 px-4 py-6 outline-none md:px-7 md:py-8">
                {children}
              </main>
              <Footer onShortcuts={openShortcuts} />
            </div>
            <CommandPalette open={palette} onOpenChange={setPalette} room={paletteRoom} />
            <ShortcutsDialog open={shortcuts} onOpenChange={setShortcuts} />
          </SidebarProvider>
          </ShipOffRoom>
        </RoomReport>
      </JumpTargetsProvider>
    </TooltipProvider>
  );
}

/**
 * One item in the Sidebar. A count, when there is one, comes in as `children`, from the server's answer. `sub` is a list
 * indented under it, such as Your agents' shortcuts.
 */
function NavLink({ item, href, current, children, sub }: { item: { label: string; icon: LucideIcon }; href: string; current: boolean; children?: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={current} tooltip={item.label}>
        <Link href={href} prefetch={false} aria-current={current ? "page" : undefined}>
          <item.icon aria-hidden />
          <span>{item.label}</span>
          {children}
        </Link>
      </SidebarMenuButton>
      {sub}
    </SidebarMenuItem>
  );
}

/**
 * Your agents' shortcuts (issue 893): each opens that agent's profile, and is current there. An agent's name is its owner's
 * text, so it shows as plain text, never markup. Collapsed to icons, the list hides with the other names.
 */
function AgentShortcuts({ shortcuts, pathname }: { shortcuts: AgentShortcut[]; pathname: string }) {
  return (
    <SidebarMenuSub aria-label="Agent shortcuts">
      {shortcuts.map((shortcut) => {
        const current = pathname === shortcut.href;
        const name = plainName(shortcut.name);
        return (
          <SidebarMenuSubItem key={shortcut.id}>
            <SidebarMenuSubButton asChild isActive={current}>
              <Link href={shortcut.href} prefetch={false} aria-current={current ? "page" : undefined} title={name}>
                <span>{name}</span>
              </Link>
            </SidebarMenuSubButton>
          </SidebarMenuSubItem>
        );
      })}
    </SidebarMenuSub>
  );
}

/**
 * A part's name, which also names its navigation. Collapsed to icons, the demo draws a thin line in its place; the name stays
 * for assistive technology.
 */
function PartLabel({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <>
      <SidebarGroupLabel id={id} className="h-auto px-2 pt-2 pb-1.5 text-[11.5px] font-semibold tracking-[0.02em] text-faint">
        {children}
      </SidebarGroupLabel>
      <SidebarSeparator className="mx-1.5 mb-1 hidden group-data-[collapsible=icon]:block" />
    </>
  );
}

function TopBar({ roomName, todayInRoom, onPalette }: { roomName: string | null; todayInRoom: boolean; onPalette: () => void }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const { toggleSidebar, isMobile, open } = useSidebar();
  const crumbs = crumbsFor(pathname, roomName === null ? null : plainName(roomName), todayInRoom, search.get("section"));
  const toggle = isMobile ? "Open menu" : open ? "Collapse sidebar" : "Expand sidebar";
  return (
    <header className="sticky top-0 z-20 flex h-[52px] items-center gap-3 border-b border-border bg-background px-4 md:px-5">
      <button type="button" onClick={toggleSidebar} aria-label={toggle} title={isMobile ? toggle : `${toggle} (⌘B)`} aria-keyshortcuts={isMobile ? undefined : "Meta+B Control+B"} className="grid size-11 flex-none place-items-center rounded-md text-muted-foreground outline-none hover:bg-sunk hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 md:size-8">
        <PanelLeft className="size-4" aria-hidden />
      </button>
      {crumbs.length > 0 ? (
        <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
          <ol className="flex min-w-0 items-center gap-1.5 text-sm">
            {crumbs.map((crumb, index) => {
              const last = index === crumbs.length - 1;
              return (
                <li key={index} className="flex min-w-0 items-center gap-1.5">
                  {index > 0 ? (
                    <span aria-hidden className="text-faint">
                      /
                    </span>
                  ) : null}
                  {last ? (
                    <span aria-current="page" className="truncate font-medium text-foreground">
                      {crumb.label}
                    </span>
                  ) : crumb.href ? (
                    <Link href={crumb.href} prefetch={false} className="truncate text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">
                      {crumb.label}
                    </Link>
                  ) : (
                    <span className="truncate text-muted-foreground" title={crumb.label}>
                      {crumb.label}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        </nav>
      ) : (
        <span className="flex-1" />
      )}
      {/* Named by its visible words, so speech control finds it by what it says; the key is a hint beside them. */}
      <button type="button" onClick={onPalette} aria-keyshortcuts="Meta+K Control+K" className="flex h-11 flex-none items-center gap-2 rounded-md border border-control bg-surface px-3 text-sm text-muted-foreground outline-none hover:border-faint hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 md:h-8">
        <Search className="size-4" aria-hidden />
        <span className="sr-only sm:not-sr-only">Jump to anything</span>
        <span aria-hidden className="hidden sm:inline">
          <Kbd>⌘K</Kbd>
        </span>
      </button>
    </header>
  );
}

/**
 * The small footer on every signed-in page. It links only pages that exist (`footer-links.ts`); Terms, Privacy, Security,
 * Status, Docs, Contact and Cookie preferences join when each is published.
 */
function Footer({ onShortcuts }: { onShortcuts: () => void }) {
  return (
    <footer className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border px-4 py-5 text-xs text-faint md:px-7">
      <span className="flex items-center gap-2">
        <BrandMark />
        <span suppressHydrationWarning>© {new Date().getFullYear()} Open Network LLC</span>
      </span>
      <button type="button" onClick={onShortcuts} className="rounded-sm underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">
        Keyboard shortcuts
      </button>
      {FOOTER_LINKS.map((link) => (
        <Link key={link.href} href={link.href} prefetch={false} className="rounded-sm underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">
          {link.label}
        </Link>
      ))}
    </footer>
  );
}
