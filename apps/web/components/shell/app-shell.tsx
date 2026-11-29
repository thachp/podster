"use client";

import { PanelLeft, Search } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { BrandMark, Kbd } from "@/components/design-system/bits";
import { Count } from "@/components/design-system/status";
import { plainName } from "@/components/agent-content/text";
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider, useSidebar } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ORG_COOKIE } from "@/lib/gateway/forward";
import { AccountMenu, initialsOf, type AccountMenuProps } from "./account-menu";
import { CommandPalette, forgetRoomList } from "./command-palette";
import { JumpTargetsProvider } from "./jump-targets";
import { crumbsFor, currentItem, GLOBAL_NAV, ROOM_TODAY, roomPageOf, roomPath, todayHref, todayRoomOf, visibleRoomPages } from "./nav";
import { RoomReport, type ShellRoom } from "./shell-room";
import { ShortcutsDialog } from "./shortcuts-dialog";

export type { ShellRoom };

const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || target.closest('[contenteditable]:not([contenteditable="false"])') !== null || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

export function AppShell({
  unread,
  account,
  room = null,
  sidebarOpen = true,
  staleOrg = false,
  children,
}: {
  unread: number | null;
  account: AccountMenuProps;
  room?: ShellRoom | null;
  /** The person's last choice, from the Sidebar's own cookie, so a collapsed Sidebar stays collapsed across a reload. */
  sidebarOpen?: boolean;
  staleOrg?: boolean;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const search = useSearchParams();
  const router = useRouter();
  const [palette, setPalette] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);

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

  // The room in the URL decides which room's pages show. Its name and Rules come from the server's read only when it's
  // that room's read, so a stale one can never name another room or offer its Rules.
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
  const paletteRoom = inRoom ? { id: inRoom.id, name: known?.name ?? "This workroom", canManage: known?.canManage ?? false } : null;
  const openShortcuts = useCallback(() => setShortcuts(true), []);

  return (
    <TooltipProvider>
      <JumpTargetsProvider>
        <RoomReport value={setReported}>
          {/* The demo's Sidebar width, 236 px, and its icon width when collapsed. */}
          <SidebarProvider defaultOpen={sidebarOpen} style={{ "--sidebar-width": "236px", "--sidebar-width-icon": "52px" } as React.CSSProperties}>
            <a href="#main-content" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:m-2 focus:rounded-md focus:bg-background focus:p-2">
              Skip to content
            </a>
            <Sidebar collapsible="icon">
              <SidebarHeader>
                <Link href="/attention" prefetch={false} className="flex h-9 items-center gap-2.5 rounded-md px-2 text-[15px] font-semibold tracking-[-0.01em] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 group-data-[collapsible=icon]:px-[7px]">
                  <BrandMark />
                  <span className="group-data-[collapsible=icon]:sr-only">Podster</span>
                </Link>
              </SidebarHeader>
              <SidebarContent>
                <SidebarGroup>
                  <SidebarGroupContent>
                    <nav aria-label="Primary">
                      <SidebarMenu>
                        {GLOBAL_NAV.map((item) => {
                          const current = currentItem(GLOBAL_NAV, pathname) === item && !inRoom;
                          return (
                            <SidebarMenuItem key={item.href}>
                              <SidebarMenuButton asChild isActive={current} tooltip={item.label}>
                                <Link href={item.href} prefetch={false} aria-current={current ? "page" : undefined}>
                                  <item.icon aria-hidden />
                                  <span>{item.label}</span>
                                  {item.href === "/attention" && unread !== null ? (
                                    <span className="ml-auto group-data-[collapsible=icon]:hidden">
                                      <Count value={unread} label={`${unread} unread`} needsYou />
                                    </span>
                                  ) : null}
                                </Link>
                              </SidebarMenuButton>
                            </SidebarMenuItem>
                          );
                        })}
                      </SidebarMenu>
                    </nav>
                  </SidebarGroupContent>
                </SidebarGroup>
                {inRoom ? (
                  <SidebarGroup>
                    <SidebarGroupContent className="flex flex-col gap-1">
                      <RoomCard name={known?.name ?? null} />
                      <nav aria-label="Workroom">
                        <SidebarMenu>
                          <SidebarMenuItem>
                            <SidebarMenuButton asChild isActive={todayInRoom} tooltip={ROOM_TODAY.label}>
                              <Link href={todayHref(inRoom.id)} prefetch={false} aria-current={todayInRoom ? "page" : undefined}>
                                <ROOM_TODAY.icon aria-hidden />
                                <span>{ROOM_TODAY.label}</span>
                              </Link>
                            </SidebarMenuButton>
                          </SidebarMenuItem>
                          {visibleRoomPages(known?.canManage ?? false).map((page) => {
                            const current = !todayInRoom && roomPageOf(inRoom.segment) === page;
                            return (
                              <SidebarMenuItem key={page.segment}>
                                <SidebarMenuButton asChild isActive={current} tooltip={page.label}>
                                  <Link href={`/w/${inRoom.id}/${page.segment}`} prefetch={false} aria-current={current ? "page" : undefined}>
                                    <page.icon aria-hidden />
                                    <span>{page.label}</span>
                                  </Link>
                                </SidebarMenuButton>
                              </SidebarMenuItem>
                            );
                          })}
                        </SidebarMenu>
                      </nav>
                    </SidebarGroupContent>
                  </SidebarGroup>
                ) : null}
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
        </RoomReport>
      </JumpTargetsProvider>
    </TooltipProvider>
  );
}

/** The workroom the person is in. A link to Your workrooms, never a selector, so it can't switch a target in place (AC-21). */
function RoomCard({ name }: { name: string | null }) {
  const shown = name === null ? "This workroom" : plainName(name);
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton asChild size="lg" tooltip={`${shown}, switch workroom`} className="border border-border">
          <Link href="/workrooms" prefetch={false}>
            <span aria-hidden className="grid size-7 flex-none place-items-center rounded-md bg-sunk font-mono text-[10.5px] font-semibold text-muted-foreground group-data-[collapsible=icon]:size-4 group-data-[collapsible=icon]:text-[8px]">
              {name === null ? "W" : initialsOf(name) || "W"}
            </span>
            <span className="grid min-w-0 flex-1 leading-tight">
              <span className="truncate font-medium">{shown}</span>
              <span className="sr-only">, </span>
              <span className="truncate text-xs text-muted-foreground">Switch workroom</span>
            </span>
          </Link>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function TopBar({ roomName, todayInRoom, onPalette }: { roomName: string | null; todayInRoom: boolean; onPalette: () => void }) {
  const pathname = usePathname();
  const { toggleSidebar, isMobile, open } = useSidebar();
  const crumbs = crumbsFor(pathname, roomName === null ? null : plainName(roomName), todayInRoom);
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
 * The small footer on every signed-in page. Terms, Privacy and Status pages don't exist yet, so they aren't linked: each
 * joins when its page does.
 */
function Footer({ onShortcuts }: { onShortcuts: () => void }) {
  return (
    <footer className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border px-4 py-5 text-xs text-faint md:px-7">
      <span className="flex items-center gap-2">
        <BrandMark />
        <span>© 2026 Podster</span>
      </span>
      <button type="button" onClick={onShortcuts} className="rounded-sm underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">
        Keyboard shortcuts
      </button>
    </footer>
  );
}
