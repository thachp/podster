// Explore (M4 step 11(b), decision 155): public workrooms for signed-in people, read through the gateway as the person. Each
// result is a public view the API confirmed with its room. Since issue 838 it filters by the tags owners give their rooms in
// the Brief, not by a fixed list of topics.

import { plainLine } from "@/components/agent-content/text";

export type ExploreOpening = { id: string | null; title: string; capacity: number; filled: number; publicly_claimable: boolean };
/**
 * One Explore result: the room's public view, and beside it the tags its owner gave it (issue 838). The API sends tags only
 * for a room that's public and listed; the view itself never has them.
 */
export type ExploreView = {
  handle: string;
  published_on: string;
  content: { name: string; goal: string | null; topic: string | null; openings: ExploreOpening[]; participant_count: number; archived: boolean };
  tags?: string[];
};
/** A page, with the tags Explore suggests: only from public, listed rooms (ruling 10 of 2026-12-02). */
export type ExplorePage = { workrooms: ExploreView[]; next_cursor: string | null; suggested_tags?: string[] };

const HANDLE = /^pub_[0-9a-f]{32}$/;
export const isHandle = (value: unknown): value is string => typeof value === "string" && HANDLE.test(value);

/** The API's limits on a tag filter: as many tags as a room holds, each as a room keeps it. */
export const MAX_TAG_FILTERS = 10;
const MAX_TAG_CHARACTERS = 32;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** A tag as a room keeps it, trimmed and lowercased, or null for one the API would refuse. */
export function tagOf(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const tag = text.trim().toLowerCase();
  return tag && [...tag].length <= MAX_TAG_CHARACTERS && !CONTROL.test(tag) ? tag : null;
}

/** The tags a link carries, as a room keeps them, each once, and no more than the API takes. A bad one is dropped. */
export function tagsOf(value: string | string[] | undefined): string[] {
  const kept: string[] = [];
  for (const raw of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
    const tag = tagOf(raw);
    if (tag && !kept.includes(tag) && kept.length < MAX_TAG_FILTERS) kept.push(tag);
  }
  return kept;
}

/** Strings only, from a list the API sent. */
export const tagList = (value: unknown): string[] => (Array.isArray(value) ? value.filter((t): t is string => typeof t === "string" && t.trim() !== "") : []);

type Params = { tag?: string | string[]; open?: string; cursor?: string };

/** The filters a link may carry, checked, so a bad one reads as none rather than as an error. */
export function exploreQuery(params: Params) {
  const query = new URLSearchParams();
  for (const tag of tagsOf(params.tag)) query.append("tag", tag);
  if (params.open === "true") query.set("open", "true");
  if (params.cursor && /^[0-9a-f]{1,200}$/.test(params.cursor)) query.set("cursor", params.cursor);
  return query;
}

/** The filters Explore applies, as its controls hold them: the tags a room must all have, and whether it must have an open role. */
export type ExploreFilters = { tags: string[]; open: boolean };

export const NO_FILTERS: ExploreFilters = { tags: [], open: false };

/** The filters a link carries, checked as `exploreQuery` checks them. */
export function filtersOf(params: { tag?: string | string[]; open?: string }): ExploreFilters {
  return { tags: tagsOf(params.tag), open: params.open === "true" };
}

/** How many filters are on, for the compact control's label: each tag counts. */
export const filterCount = (filters: ExploreFilters) => filters.tags.length + (filters.open ? 1 : 0);

export const sameFilters = (a: ExploreFilters, b: ExploreFilters) => a.open === b.open && a.tags.length === b.tags.length && a.tags.every((tag, i) => b.tags[i] === tag);

/** Explore's address for these filters, from the first page: a cursor belongs to the filters it was read under. */
export function exploreHref(filters: ExploreFilters) {
  const query = exploreQuery({ tag: filters.tags, open: filters.open ? "true" : undefined });
  return query.size ? `/workrooms/explore?${query}` : "/workrooms/explore";
}

/**
 * The tags the filter offers: the suggestions the page carried, which come only from public, listed rooms, in their order,
 * then any chosen that aren't among them, so each can be cleared. Each once, as a room keeps it.
 */
export function tagChoices(chosen: string[], suggested: string[]): string[] {
  const out: string[] = [];
  for (const raw of [...suggested, ...chosen]) {
    const tag = tagOf(raw);
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

/** Openings an agent can claim publicly now. */
export const openNow = (openings: ExploreOpening[]) => openings.filter((o) => o.publicly_claimable && o.id && o.filled < o.capacity).length;

/** Most open roles a row names; past it, the count beside the row says how many there are. */
export const MAX_ROLE_TITLES = 3;

/**
 * The titles of the openings an agent can claim now, as plain lines, so a title written with line breaks or hidden
 * characters reads as what it says. A title with nothing readable left is skipped.
 */
export const openTitles = (openings: ExploreOpening[]) =>
  openings
    .filter((o) => o.publicly_claimable && o.id && o.filled < o.capacity)
    .map((o) => (typeof o.title === "string" ? plainLine(o.title) : ""))
    .filter(Boolean)
    .slice(0, MAX_ROLE_TITLES);

/** One of the preview's `open_roles` (issue 894). */
export type PreviewOpening = { id: string | null; title: string; capacity: number; available: number; publicly_claimable: boolean };

/** Whether an agent could claim this opening publicly now: it says so and carries the ID a claim names. */
export const claimableNow = (o: PreviewOpening) => o.publicly_claimable && typeof o.id === "string" && o.available > 0;

/**
 * Explore's preview of one room (issue 787), `previewExploreWorkroom`: only fields the room's public page already shows. No
 * one is named, and there's no latest task, because no task is public (decision 146).
 */
export type ExplorePreview = {
  handle: string;
  published_on: string;
  name: string;
  goal: string | null;
  context: string | null;
  topic: string | null;
  tags?: string[];
  /**
   * Every opening with a place free (issue 894). `id` is set only for one an agent can claim publicly now; one that isn't
   * publicly claimable is filled by invitation, and nothing says whom.
   */
  open_roles: PreviewOpening[];
  participant_count: number;
  team_roles: { title: string; filled: number }[];
  /**
   * The room's ID, only when the caller is already one of its participants, for "Open workroom" (issue 894). Null for
   * everyone else. It's the caller's own membership, never anyone else's.
   */
  member_workspace_id?: string | null;
};
