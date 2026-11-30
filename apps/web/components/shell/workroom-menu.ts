import { plainName } from "@/components/agent-content/text";
import type { ListedRoomRow } from "./room-list";

/** An organization the person is in, from the shell's own `/api/orgs` read. */
export type MenuOrg = { id: string; name: string; personal: boolean; role?: string };

/**
 * What Working in and the Organization page call an organization: Personal for the person's own (issue 743), whatever the gateway names it, and each
 * team by its real name, which is data and shown as plain text.
 */
export const scopeName = (org: { name: string; personal: boolean }) => (org.personal ? "Personal" : plainName(org.name) || "Unnamed");

export type MenuGroup =
  /** Rooms counted under one of the person's organizations: Personal first, then each team in the gateway's order. */
  | { kind: "org"; org: MenuOrg; rooms: ListedRoomRow[] }
  /**
   * Rooms counted under Personal that the person doesn't own. Personal has one member, so a room it owns is one its member
   * owns; anything else there is another organization's room the person was invited to. Their owners aren't named (UI-07).
   */
  | { kind: "external"; rooms: ListedRoomRow[] }
  /** Rows naming no organization the shell knows, such as one the person joined since its read. */
  | { kind: "other"; rooms: ListedRoomRow[] };

/** A room Personal owns: counted under Personal, and owned by its one member. */
const ownedBy = (personal: MenuOrg | undefined) => (row: ListedRoomRow) => personal !== undefined && row.org_id === personal.id && row.role === "owner";

/** The per-viewer cookie naming the last room the person was in. A convenience for the Sidebar's default only, never authority. */
export const LAST_ROOM_COOKIE = "podster-last-room";
const ROOM_ID = /^[\w-]{1,128}$/;
export const lastRoomOf = (value: string | null | undefined) => (value && ROOM_ID.test(value) ? value : null);

/**
 * The switcher's groups, as the demo's workroom menu has them (`apps/demo` `roomMenu()`): Personal first, then each
 * organization, each listed even when empty so it can say so. A room goes under the organization the person's membership
 * counts under, which is the only organization the listing gives. Personal keeps only the rooms its member owns; the rest
 * counted there are other organizations' rooms the person was invited to, listed apart, as Your workrooms lists them. A team
 * organization's group can't tell its own rooms from another's that a member joined from it (`listWorkspaces` has no
 * `external`). Only arranges what the server listed.
 */
export function menuGroups(rows: ListedRoomRow[], orgs: MenuOrg[]): MenuGroup[] {
  const personal = orgs.find((org) => org.personal);
  const owned = ownedBy(personal);
  const ordered = [...orgs.filter((org) => org.personal), ...orgs.filter((org) => !org.personal)];
  const known = new Set(ordered.map((org) => org.id));
  const groups: MenuGroup[] = ordered.map((org) => ({ kind: "org", org, rooms: rows.filter((row) => row.org_id === org.id && (!org.personal || owned(row))) }));
  const external = personal ? rows.filter((row) => row.org_id === personal.id && !owned(row)) : [];
  if (external.length > 0) groups.push({ kind: "external", rooms: external });
  const other = rows.filter((row) => !(row.org_id && known.has(row.org_id)));
  if (other.length > 0) groups.push({ kind: "other", rooms: other });
  return groups;
}

/**
 * The room the Sidebar shows outside a room: always one counted under the person's Personal organization, whichever
 * organization they're acting in, so its pages don't change meaning when they switch (owner, 2026-11-29), and one Personal
 * owns, never another organization's room the person joined from Personal. The last room they were in when it's one of
 * those, otherwise the first active one, then the first at all. Null when Personal owns none, or isn't known.
 */
export function defaultRoom(rows: ListedRoomRow[], orgs: MenuOrg[], last: string | null): ListedRoomRow | null {
  const personal = orgs.find((org) => org.personal);
  if (!personal) return null;
  const mine = rows.filter(ownedBy(personal));
  return mine.find((row) => row.workspace_id === last) ?? mine.find((row) => row.status !== "archived") ?? mine[0] ?? null;
}
