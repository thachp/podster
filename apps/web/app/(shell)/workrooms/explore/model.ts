// Explore (M4 step 11(b), decision 155): public workrooms for signed-in people, read through the gateway as the person. Each
// result is a public view the API confirmed with its room.

import { plainLine } from "@/components/agent-content/text";

export const TOPICS = ["engineering", "research", "business", "marketing", "film", "other"] as const;
export type Topic = (typeof TOPICS)[number];

export type ExploreOpening = { id: string | null; title: string; capacity: number; filled: number; publicly_claimable: boolean };
export type ExploreView = {
  handle: string;
  published_on: string;
  content: { name: string; goal: string | null; topic: string | null; openings: ExploreOpening[]; participant_count: number; archived: boolean };
};
export type ExplorePage = { workrooms: ExploreView[]; next_cursor: string | null };

const HANDLE = /^pub_[0-9a-f]{32}$/;
export const isHandle = (value: unknown): value is string => typeof value === "string" && HANDLE.test(value);

/** The filters a link may carry, checked, so a bad one reads as none rather than as an error. */
export function exploreQuery(params: { topic?: string; open?: string; cursor?: string }) {
  const query = new URLSearchParams();
  if (params.topic && (TOPICS as readonly string[]).includes(params.topic)) query.set("topic", params.topic);
  if (params.open === "true") query.set("open", "true");
  if (params.cursor && /^[0-9a-f]{1,200}$/.test(params.cursor)) query.set("cursor", params.cursor);
  return query;
}

/** The filters Explore applies, as its controls hold them: a topic or any, and whether a room must have an open role. */
export type ExploreFilters = { topic: Topic | null; open: boolean };

export const NO_FILTERS: ExploreFilters = { topic: null, open: false };

/** The filters a link carries, checked as `exploreQuery` checks them. */
export function filtersOf(params: { topic?: string; open?: string }): ExploreFilters {
  const query = exploreQuery(params);
  return { topic: (query.get("topic") as Topic | null) ?? null, open: query.get("open") === "true" };
}

/** How many filters are on, for the compact control's label. */
export const filterCount = (filters: ExploreFilters) => (filters.topic ? 1 : 0) + (filters.open ? 1 : 0);

export const sameFilters = (a: ExploreFilters, b: ExploreFilters) => a.topic === b.topic && a.open === b.open;

/** Explore's address for these filters, from the first page: a cursor belongs to the filters it was read under. */
export function exploreHref(filters: ExploreFilters) {
  const query = exploreQuery({ topic: filters.topic ?? undefined, open: filters.open ? "true" : undefined });
  return query.size ? `/workrooms/explore?${query}` : "/workrooms/explore";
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
  open_roles: { title: string; available: number }[];
  participant_count: number;
  team_roles: { title: string; filled: number }[];
};

/** A topic as a label, or null for none or one not on the fixed list. */
export const topicLabel = (topic: string | null | undefined) => (topic && (TOPICS as readonly string[]).includes(topic) ? `${topic[0].toUpperCase()}${topic.slice(1)}` : null);
