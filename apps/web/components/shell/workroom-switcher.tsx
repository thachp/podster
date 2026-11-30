"use client";

import { Building2, Check, ChevronsUpDown, LayoutGrid, Plus } from "lucide-react";
import Link from "next/link";
import { Fragment, useEffect, useId, useState } from "react";
import { plainLine, plainName } from "@/components/agent-content/text";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { ROLE_LABELS } from "@/app/(shell)/w/[id]/team/model";
import { initialsOf } from "./account-menu";
import { readRooms, type ListedRoomRow, type RoomList } from "./room-list";
import { menuGroups, type MenuGroup, type MenuOrg } from "./workroom-menu";

/** What the card names: a room, Personal with no rooms, or not known yet. */
export type SwitcherCard = { kind: "room"; name: string | null } | { kind: "empty"; personal: MenuOrg } | { kind: "loading" } | { kind: "unknown" };

/** A name is data. One with nothing readable left still needs words. */
const named = (name: string | undefined) => plainLine(name ?? "") || "Unnamed";

/**
 * Where the menu opens: beside the sidebar, level with the card's top, as the demo's `.rmenu` is placed; below the card on a
 * phone, where the sidebar is a sheet.
 */
export const switcherPlacement = (isMobile: boolean) => (isMobile ? ({ side: "bottom", align: "start", sideOffset: 6 } as const) : ({ side: "right", align: "start", sideOffset: 16 } as const));

const ITEM = "flex min-h-9 w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm text-foreground outline-none focus:bg-sunk focus:text-foreground data-[highlighted]:bg-sunk";

/**
 * The Sidebar's workroom card and its menu (the demo's `.room` and `roomMenu()`). All workrooms, Create an organization and
 * Start a workroom come first and stay put while the groups below them scroll (issue 743). The menu only links: each room opens at its
 * own URL, so nothing switches a target in place (AC-21), and each room still decides what it shows. Its list is the one ⌘K
 * reads, on open and kept for a minute; the card never reads.
 */
export function WorkroomSwitcher({ card, orgs, currentRoom, currentOrg }: { card: SwitcherCard; orgs: MenuOrg[] | null; currentRoom: string | null; currentOrg: string | null }) {
  const { isMobile } = useSidebar();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<RoomList | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    void readRooms().then((read) => live && setList(read));
    return () => {
      live = false;
    };
  }, [open]);

  const title = card.kind === "room" ? (card.name === null ? "This workroom" : plainName(card.name)) : card.kind === "empty" ? plainName(card.personal.name) || "Personal" : "Workrooms";
  const mark = card.kind === "room" ? (card.name === null ? "W" : initialsOf(card.name) || "W") : card.kind === "empty" ? initialsOf(card.personal.name) || "P" : "W";
  const sub = card.kind === "empty" ? (currentOrg === card.personal.id ? "No workrooms yet · start one" : "No workrooms yet") : card.kind === "loading" ? "Loading workrooms…" : "Switch workroom";

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton size="lg" tooltip={`${title}, ${sub}`} className="border border-border data-[state=open]:bg-sunk">
              <span aria-hidden className="grid size-7 flex-none place-items-center rounded-md bg-sunk font-mono text-[10.5px] font-semibold text-muted-foreground group-data-[collapsible=icon]:size-4 group-data-[collapsible=icon]:text-[8px]">
                {mark}
              </span>
              <span className="grid min-w-0 flex-1 text-left leading-tight">
                <span className="truncate font-medium">{title}</span>
                <span className="sr-only">, </span>
                <span className="truncate text-xs text-muted-foreground">{sub}</span>
              </span>
              <ChevronsUpDown className="ml-auto size-4 text-faint" aria-hidden />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            aria-label="Workrooms"
            aria-labelledby={undefined}
            {...switcherPlacement(isMobile)}
            collisionPadding={16}
            // Only the rooms scroll, so the actions above them stay in view however long the list is (issue 743).
            className="flex w-[min(280px,calc(100vw-32px))] flex-col overflow-hidden rounded-[12px] border-border p-0 shadow-raised"
          >
            <div data-slot="switcher-actions" className="flex flex-none flex-col p-1">
              <MenuLink href="/workrooms" icon={<LayoutGrid aria-hidden className="size-4 text-muted-foreground" />} label="All workrooms" />
              <MenuLink href="/organizations/new" icon={<Building2 aria-hidden className="size-4 text-muted-foreground" />} label="Create an organization" />
              <MenuLink href="/workrooms/new" icon={<Plus aria-hidden className="size-4 text-muted-foreground" />} label="Start a workroom" />
            </div>
            <DropdownMenuSeparator className="mx-0 my-0 flex-none" />
            <div data-slot="switcher-rooms" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1">
              <MenuBody list={list} orgs={orgs} currentRoom={currentRoom} currentOrg={currentOrg} />
            </div>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function MenuBody({ list, orgs, currentRoom, currentOrg }: { list: RoomList | null; orgs: MenuOrg[] | null; currentRoom: string | null; currentOrg: string | null }) {
  if (list === null) return <p className="px-2.5 py-2 text-sm text-muted-foreground">Loading workrooms…</p>;
  if (!list.ok) return <p className="px-2.5 py-2 text-sm text-muted-foreground">Your workrooms couldn't be listed just now.</p>;
  const groups = menuGroups(list.rows, orgs ?? []);
  if (groups.length === 0) return <p className="px-2.5 py-2 text-sm text-muted-foreground">No workrooms yet.</p>;
  return (
    <>
      {groups.map((group, index) => (
        <Fragment key={group.kind === "org" ? group.org.id : group.kind}>
          {index > 0 ? <DropdownMenuSeparator className="-mx-1" /> : null}
          <Group group={group} currentRoom={currentRoom} currentOrg={currentOrg} />
        </Fragment>
      ))}
    </>
  );
}

function Group({ group, currentRoom, currentOrg }: { group: MenuGroup; currentRoom: string | null; currentOrg: string | null }) {
  const id = useId();
  const label = group.kind === "external" ? "Other organizations" : group.kind === "other" ? "Other workrooms" : group.org.personal ? "Personal" : named(group.org.name);
  return (
    <DropdownMenuGroup aria-labelledby={id}>
      <p id={id} className="px-2.5 pt-1.5 pb-1 text-xs text-faint">
        {label}
      </p>
      {group.rooms.length > 0 ? group.rooms.map((room) => <RoomItem key={room.workspace_id} room={room} current={room.workspace_id === currentRoom} />) : group.kind === "org" ? <EmptyGroup org={group.org} currentOrg={currentOrg} /> : null}
    </DropdownMenuGroup>
  );
}

function RoomItem({ room, current }: { room: ListedRoomRow; current: boolean }) {
  const name = named(room.workspace_name);
  const sub = room.status === "archived" ? "Archived" : room.role ? (ROLE_LABELS[room.role] ?? "Member") : "Workroom";
  return (
    <DropdownMenuItem asChild className={ITEM}>
      <Link href={`/w/${encodeURIComponent(room.workspace_id)}/overview`} prefetch={false} aria-current={current ? "page" : undefined}>
        <span aria-hidden className="grid size-6 flex-none place-items-center rounded-md bg-sunk font-mono text-[10.5px] font-semibold text-muted-foreground">
          {initialsOf(room.workspace_name ?? "") || "W"}
        </span>
        <span className="grid min-w-0 flex-1 leading-tight">
          <span className="truncate">{name}</span>
          <span className="sr-only">, </span>
          <span className="truncate text-xs text-muted-foreground">{sub}</span>
        </span>
        {/* aria-current says it; the tick is only for the eye. */}
        {current ? <Check aria-hidden className="size-4 flex-none text-foreground" /> : null}
      </Link>
    </DropdownMenuItem>
  );
}

/**
 * An organization with no rooms, as the demo says it. A room goes to the organization the person is acting in, so "start one"
 * is offered only there; anywhere else it says so on Your workrooms.
 */
function EmptyGroup({ org, currentOrg }: { org: MenuOrg; currentOrg: string | null }) {
  const here = org.id === currentOrg;
  return (
    <DropdownMenuItem asChild className={ITEM}>
      <Link href={here ? "/workrooms/new" : "/workrooms"} prefetch={false}>
        <span aria-hidden className="grid size-6 flex-none place-items-center rounded-md bg-sunk font-mono text-[10.5px] font-semibold text-muted-foreground">
          {initialsOf(org.name) || "W"}
        </span>
        <span className="grid min-w-0 flex-1 leading-tight">
          <span className="truncate">{org.personal ? plainName(org.name) || "Personal" : "No workrooms yet"}</span>
          <span className="sr-only">, </span>
          <span className="truncate text-xs text-muted-foreground">{org.personal ? (here ? "No workrooms yet · start one" : "No workrooms yet") : here ? "Start one" : "Switch to it to start one"}</span>
        </span>
      </Link>
    </DropdownMenuItem>
  );
}

function MenuLink({ href, icon, label }: { href: string; icon: React.ReactNode; label: string }) {
  return (
    <DropdownMenuItem asChild className={ITEM}>
      <Link href={href} prefetch={false}>
        {icon}
        {label}
      </Link>
    </DropdownMenuItem>
  );
}
