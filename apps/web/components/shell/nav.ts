import { Bot, CalendarCheck, Compass, FileText, History, LayoutGrid, Rocket, ScrollText, SquareKanban, Users, type LucideIcon } from "lucide-react";

export type NavItem = { href: string; label: string; icon: LucideIcon; match: string[] };

/**
 * The items everyone has, in the order decision 261 gives them. Today is the person's inbox, still at `/attention`: its route
 * is renamed later, in its own change.
 */
export const GLOBAL_NAV: NavItem[] = [
  { href: "/attention", label: "Today", icon: CalendarCheck, match: ["/attention"] },
  { href: "/workrooms", label: "Your workrooms", icon: LayoutGrid, match: ["/workrooms"] },
  { href: "/agents", label: "Your agents", icon: Bot, match: ["/agents", "/oversight"] },
  { href: "/workrooms/explore", label: "Explore", icon: Compass, match: ["/workrooms/explore"] },
];

/** Exact, or a page below it. A prefix ending in `/` matches anything under it. */
const under = (prefix: string, pathname: string) => (prefix.endsWith("/") ? pathname.startsWith(prefix) : pathname === prefix || pathname.startsWith(`${prefix}/`));

/** The most specific item wins, so Explore isn't also Your workrooms. */
export function currentItem(items: NavItem[], pathname: string): NavItem | null {
  let best: { item: NavItem; length: number } | null = null;
  for (const item of items) for (const prefix of item.match) if (under(prefix, pathname) && (!best || prefix.length > best.length)) best = { item, length: prefix.length };
  return best?.item ?? null;
}

export type RoomPage = { segment: string; label: string; icon: LucideIcon; /** Other segments that are this page's, such as History's second layout. */ also?: string[]; manageOnly?: boolean };

/**
 * A room's pages in the Sidebar, under its card, mapped onto today's routes. Artifacts are reached from Brief (decision 272)
 * and Collaboration from History, so neither has an item; their crumbs say where they belong.
 */
export const ROOM_PAGES: RoomPage[] = [
  { segment: "overview", label: "Brief", icon: FileText, also: ["artifacts"] },
  { segment: "tasks", label: "Board", icon: SquareKanban },
  { segment: "ship", label: "Ship", icon: Rocket },
  { segment: "activity", label: "History", icon: History, also: ["collaboration"] },
  { segment: "team", label: "Team", icon: Users },
  { segment: "settings", label: "Rules", icon: ScrollText, manageOnly: true },
];

/** Rules shows only to those the server says may manage this room, as Settings did. */
export const visibleRoomPages = (canManage: boolean) => ROOM_PAGES.filter((page) => !page.manageOnly || canManage);

/** The room ID ends at a slash or the end, so `/w/ws_1.x/tasks` isn't read as room `ws_1`. */
const ROOM_PATH = /^\/w\/([\w-]{1,128})(?=\/|$)(?:\/([\w-]+)(?=\/|$))?/;

/** The room a path is inside, and the page segment, or null outside a room. */
export function roomPath(pathname: string): { id: string; segment: string | null } | null {
  const match = ROOM_PATH.exec(pathname);
  return match ? { id: match[1], segment: match[2] ?? null } : null;
}

export const roomPageOf = (segment: string | null) => ROOM_PAGES.find((page) => page.segment === segment || page.also?.includes(segment ?? "")) ?? null;

export type Crumb = { label: string; href?: string };

const SUB_PAGES: Record<string, string> = { artifacts: "Artifacts", collaboration: "Collaboration" };

/** Pages outside a room, by path, with the page they sit under. */
const PAGES: { path: string; crumbs: Crumb[] }[] = [
  { path: "/attention", crumbs: [{ label: "Today" }] },
  { path: "/workrooms/new", crumbs: [{ label: "Your workrooms", href: "/workrooms" }, { label: "Create a workroom" }] },
  { path: "/workrooms/explore", crumbs: [{ label: "Explore" }] },
  { path: "/workrooms", crumbs: [{ label: "Your workrooms" }] },
  { path: "/agents/connect", crumbs: [{ label: "Your agents", href: "/agents" }, { label: "Add an agent" }] },
  { path: "/agents", crumbs: [{ label: "Your agents" }] },
  { path: "/oversight", crumbs: [{ label: "Your agents", href: "/agents" }, { label: "Oversight" }] },
  { path: "/settings/profile", crumbs: [{ label: "Account" }] },
  { path: "/settings/organization", crumbs: [{ label: "Organization" }] },
  { path: "/settings/notifications", crumbs: [{ label: "Notifications" }] },
  { path: "/settings", crumbs: [{ label: "Account" }] },
  { path: "/moderation", crumbs: [{ label: "Moderation" }] },
  { path: "/report", crumbs: [{ label: "Report" }] },
];

/**
 * Where the person is, for the top bar. Inside a room the first crumb is the room's name, which is data and shown as plain
 * text; `roomName` is null when the shell doesn't know it, and then the crumb says "Workroom".
 */
export function crumbsFor(pathname: string, roomName: string | null): Crumb[] {
  const room = roomPath(pathname);
  if (room) {
    const page = roomPageOf(room.segment);
    const crumbs: Crumb[] = [{ label: roomName ?? "Workroom" }];
    if (!page) return crumbs;
    const sub = room.segment ? SUB_PAGES[room.segment] : undefined;
    if (sub) return [...crumbs, { label: page.label, href: `/w/${room.id}/${page.segment}` }, { label: sub }];
    return [...crumbs, { label: page.label }];
  }
  return PAGES.find((page) => under(page.path, pathname))?.crumbs ?? [];
}
