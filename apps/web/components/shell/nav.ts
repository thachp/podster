import { Bot, CalendarCheck, Compass, FileText, History, LayoutGrid, Plus, Rocket, ScrollText, SquareKanban, Users, type LucideIcon } from "lucide-react";

export type NavItem = { href: string; label: string; icon: LucideIcon; match: string[] };

const TODAY: NavItem = { href: "/attention", label: "Today", icon: CalendarCheck, match: ["/attention"] };
const YOUR_WORKROOMS: NavItem = { href: "/workrooms", label: "Your workrooms", icon: LayoutGrid, match: ["/workrooms", "/organizations/new"] };
const YOUR_AGENTS: NavItem = { href: "/agents", label: "Your agents", icon: Bot, match: ["/agents", "/oversight"] };
/** In the Workroom part only while Personal has no rooms, as the demo puts a start action where a part is empty. */
const START_WORKROOM: NavItem = { href: "/workrooms/new", label: "Start a workroom", icon: Plus, match: ["/workrooms/new"] };
const EXPLORE: NavItem = { href: "/workrooms/explore", label: "Explore", icon: Compass, match: ["/workrooms/explore"] };

/**
 * The screens everyone has, outside any room, for ⌘K and for working out which one is current. Today is the person's inbox,
 * still at `/attention`: its route is renamed later, in its own change.
 */
export const GLOBAL_NAV: NavItem[] = [TODAY, YOUR_WORKROOMS, YOUR_AGENTS, EXPLORE];

/**
 * The one Sidebar (decision 261, ordered as the demo's since 2026-11-28): Today first, then the Workroom part, then the
 * Agents part. The Workroom part is always the workroom card, a switcher whose menu lists the person's rooms by organization
 * and links to Your workrooms ("All workrooms"), and the chosen room's pages (2026-11-29). Inside a room the card is that
 * room; outside one it's a Personal room, whichever organization the person is acting in, or Personal's "No workrooms yet"
 * with Start a workroom. Spend and Track record are deferred (decision 270).
 */
export const SIDEBAR = {
  today: TODAY,
  workroom: { label: "Workroom", start: START_WORKROOM },
  agents: { label: "Agents", items: [YOUR_AGENTS, EXPLORE] },
} as const;

/**
 * Today inside a room: the same page, `/attention`, scoped by `?room=` (the spec's slice 4; decision 261 keeps the route).
 * The Sidebar's one Today item always opens `/attention`, every room's, so its count matches; the page's own switch scopes it.
 */
export const ROOM_TODAY = { label: "Today", icon: CalendarCheck } as const;
export const TODAY_ROOM_PARAM = "room";
const ROOM_ID = /^[\w-]{1,128}$/;
export const todayHref = (roomId: string) => `/attention?${TODAY_ROOM_PARAM}=${encodeURIComponent(roomId)}`;

/** The room Today is scoped to, from its path and query, or null. An ID of any other shape is no room at all. */
export function todayRoomOf(pathname: string, search: Pick<URLSearchParams, "get">): string | null {
  if (pathname !== "/attention") return null;
  const id = search.get(TODAY_ROOM_PARAM);
  return id !== null && ROOM_ID.test(id) ? id : null;
}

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
 * A room's pages in the Sidebar, under its card, mapped onto today's routes. Collaboration is reached from History, so it has
 * no item; its crumb says where it belongs. Artifacts went on 2026-11-29, and its old link redirects to the Board.
 */
export const ROOM_PAGES: RoomPage[] = [
  { segment: "overview", label: "Brief", icon: FileText },
  { segment: "tasks", label: "Board", icon: SquareKanban },
  { segment: "ship", label: "Ship", icon: Rocket },
  { segment: "activity", label: "History", icon: History, also: ["collaboration"] },
  { segment: "team", label: "Team", icon: Users },
  { segment: "settings", label: "Rules", icon: ScrollText },
];

/**
 * Every page shows to everyone in the room. Rules is read-only for those the server doesn't let manage it (DEMO-TO-WEB slice
 * 11), so nothing is `manageOnly` today; the flag stays for a page that is.
 */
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

const SUB_PAGES: Record<string, string> = { collaboration: "Collaboration" };

/** Pages below a room page, by the path after it, such as Team's Code and releases and an agent's page in the room. */
const NESTED_PAGES: { segment: string; pattern: RegExp; label: string }[] = [
  { segment: "team", pattern: /^\/code$/, label: "Code and releases" },
  { segment: "team", pattern: /^\/agents\/[\w-]{1,128}$/, label: "Agent" },
];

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
  { path: "/organizations/new", crumbs: [{ label: "Your workrooms", href: "/workrooms" }, { label: "Create an organization" }] },
  { path: "/organizations/", crumbs: [{ label: "Organization", href: "/settings/organization" }, { label: "Agent" }] },
  { path: "/settings/notifications", crumbs: [{ label: "Notifications" }] },
  { path: "/settings/connect", crumbs: [{ label: "Account", href: "/settings/profile" }, { label: "Connect your chat" }] },
  { path: "/settings", crumbs: [{ label: "Account" }] },
  { path: "/moderation", crumbs: [{ label: "Moderation" }] },
  { path: "/report", crumbs: [{ label: "Report" }] },
];

/**
 * Where the person is, for the top bar. Inside a room the first crumb is the room's name, which is data and shown as plain
 * text; `roomName` is null when the shell doesn't know it, and then the crumb says "Workroom". `todayInRoom` is Today scoped
 * to the room, which has no room path of its own.
 */
export function crumbsFor(pathname: string, roomName: string | null, todayInRoom = false): Crumb[] {
  if (todayInRoom) return [{ label: roomName ?? "Workroom" }, { label: ROOM_TODAY.label }];
  const room = roomPath(pathname);
  if (room) {
    const page = roomPageOf(room.segment);
    const crumbs: Crumb[] = [{ label: roomName ?? "Workroom" }];
    if (!page) return crumbs;
    const rest = pathname.slice(`/w/${room.id}/${room.segment}`.length).replace(/\/$/, "");
    const nested = rest ? NESTED_PAGES.find((entry) => entry.segment === room.segment && entry.pattern.test(rest))?.label : undefined;
    const sub = nested ?? (room.segment ? SUB_PAGES[room.segment] : undefined);
    if (sub) return [...crumbs, { label: page.label, href: `/w/${room.id}/${page.segment}` }, { label: sub }];
    return [...crumbs, { label: page.label }];
  }
  return PAGES.find((page) => under(page.path, pathname))?.crumbs ?? [];
}
