import { Bot, CalendarCheck, Compass, FileText, FlaskConical, GitBranch, History, LayoutGrid, Lightbulb, Palette, Plus, Rocket, Settings, SquareKanban, Users, type LucideIcon } from "lucide-react";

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
 * with Start a workroom. The Agents part is Explore, then Your agents with up to five of the acting organization's agents
 * under it as shortcuts (issue 893, the owner's direction past the demo). Spend and Track record are deferred (decision 270).
 */
export const SIDEBAR = {
  today: TODAY,
  workroom: { label: "Workroom", start: START_WORKROOM },
  agents: { label: "Agents", items: [EXPLORE, YOUR_AGENTS], shortcutsUnder: YOUR_AGENTS },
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

/** Settings' sections after General, by `?section=`, which the breadcrumb names below Settings, as the demo's does. */
const SETTINGS_SECTION_CRUMBS: Record<string, string> = { rules: "Rules", code: "Code and releases" };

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
  // Issue 797: the decision log sits between what the room is building and its work.
  // Its own icon, apart from Brief's document (issue 837). Left out of the Sidebar and ⌘K while the room has Decisions off.
  { segment: "decisions", label: "Decisions", icon: GitBranch },
  { segment: "tasks", label: "Board", icon: SquareKanban },
  // Ideas (issue 919), after the Board as the demo has it: shown only as `ideasOn` says, and a direct link still reaches it.
  { segment: "ideas", label: "Ideas", icon: Lightbulb },
  // Testing (issue 976), after Ideas as the demo has it: shown only as `testingOn` says, and a direct link still reaches it.
  { segment: "testing", label: "Testing", icon: FlaskConical },
  { segment: "ship", label: "Ship", icon: Rocket },
  // Design (issue 979), after Ship as the demo has it: shown only as `designOn` says, and a direct link still reaches it.
  { segment: "design", label: "Design", icon: Palette },
  { segment: "activity", label: "History", icon: History, also: ["collaboration"] },
  { segment: "team", label: "Team", icon: Users },
  { segment: "settings", label: "Settings", icon: Settings },
];

/**
 * Every page shows to everyone in the room. Settings, which took Rules' place on 2026-11-29 with General, Rules and Code and
 * releases as its sections, is read-only for those the server doesn't let manage it, so nothing is `manageOnly` today; the
 * flag stays for a page that is.
 */
/**
 * Decisions and Ship are left out while the room has them off (issues 837 and 891); a direct link still reaches each page.
 * Ideas (issue 919) is left out unless the room's layout says to show it (the demo's `ideaNavOn`): while it's on, and while
 * it's off to those who triage or sent one, once the room has any.
 */
export const visibleRoomPages = (canManage: boolean, decisionsOn = true, shipOn = true, ideasOn = false, testingOn = false, designOn = false) =>
  ROOM_PAGES.filter((page) => (!page.manageOnly || canManage) && (decisionsOn || page.segment !== "decisions") && (shipOn || page.segment !== "ship") && (ideasOn || page.segment !== "ideas") && (testingOn || page.segment !== "testing") && (designOn || page.segment !== "design"));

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

/** Pages below a room page, by the path after it, such as an agent's page in the room. */
const NESTED_PAGES: { segment: string; pattern: RegExp; label: string }[] = [
  { segment: "team", pattern: /^\/agents\/[\w-]{1,128}$/, label: "Agent" },
  { segment: "decisions", pattern: /^\/new$/, label: "New decision" },
  { segment: "decisions", pattern: /^\/[\w-]{1,128}$/, label: "Decision" },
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
  { path: "/account/connect", crumbs: [{ label: "Account", href: "/account" }, { label: "Connect your chat" }] },
  { path: "/account", crumbs: [{ label: "Account" }] },
  { path: "/organization", crumbs: [{ label: "Organization" }] },
  { path: "/organizations/new", crumbs: [{ label: "Your workrooms", href: "/workrooms" }, { label: "Create an organization" }] },
  { path: "/organizations/", crumbs: [{ label: "Organization", href: "/organization" }, { label: "Agent" }] },
  { path: "/notifications", crumbs: [{ label: "Notifications" }] },
  { path: "/moderation/payments", crumbs: [{ label: "Moderation", href: "/moderation" }, { label: "Payments to check" }] },
  { path: "/moderation", crumbs: [{ label: "Moderation" }] },
  { path: "/report", crumbs: [{ label: "Report" }] },
];

/**
 * Where the person is, for the top bar. Inside a room the first crumb is the room's name, which is data and shown as plain
 * text; `roomName` is null when the shell doesn't know it, and then the crumb says "Workroom". `todayInRoom` is Today scoped
 * to the room, which has no room path of its own. `section` is the page's `?section=`, which only Settings names.
 */
export function crumbsFor(pathname: string, roomName: string | null, todayInRoom = false, section: string | null = null): Crumb[] {
  if (todayInRoom) return [{ label: roomName ?? "Workroom" }, { label: ROOM_TODAY.label }];
  const room = roomPath(pathname);
  if (room) {
    const page = roomPageOf(room.segment);
    const crumbs: Crumb[] = [{ label: roomName ?? "Workroom" }];
    if (!page) return crumbs;
    const rest = pathname.slice(`/w/${room.id}/${room.segment}`.length).replace(/\/$/, "");
    const nested = rest ? NESTED_PAGES.find((entry) => entry.segment === room.segment && entry.pattern.test(rest))?.label : undefined;
    const settingsSection = room.segment === "settings" && !rest && section !== null && Object.hasOwn(SETTINGS_SECTION_CRUMBS, section) ? SETTINGS_SECTION_CRUMBS[section] : undefined;
    const sub = nested ?? settingsSection ?? (room.segment ? SUB_PAGES[room.segment] : undefined);
    if (sub) return [...crumbs, { label: page.label, href: `/w/${room.id}/${page.segment}` }, { label: sub }];
    return [...crumbs, { label: page.label }];
  }
  return PAGES.find((page) => under(page.path, pathname))?.crumbs ?? [];
}
