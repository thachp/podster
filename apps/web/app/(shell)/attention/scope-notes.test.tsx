import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { AttentionScreen } from "./attention-screen";
import type { Attention, Gaps } from "./load-attention";
import { scopeAttention } from "./scope-notes";

/**
 * Followups row 172: on a Today scoped to one room, the notes about what Today couldn't read came from every room. They now
 * keep only what concerns this room, and a cross-room note that can't say which room says so.
 */

const ROOM = { id: "ws_here", name: "Billing", canManage: true };
const noGaps: Gaps = { reviewsFailed: [], reviewsFull: [], reviewsUnchecked: [], approvalsFailed: [], approvalsFull: [], approvalsUnchecked: [], liveFailed: [], liveUnchecked: [], liveFailedRooms: [], liveUncheckedRooms: [] };

const attention = (over: Partial<Attention> = {}): Attention => ({
  inbox: { events: [], acked_seq: 0, unread: 0, dropped: 0 },
  updates: { items: [], more: false, maybeMore: false, incomplete: false },
  reviews: [],
  failedRooms: 0,
  fullRooms: 0,
  uncheckedRooms: 0,
  roomNames: { ws_here: "Billing", ws_other: "Docs" },
  taskTitles: {},
  approvals: { state: "unavailable" },
  roomRoles: { ws_here: "owner", ws_other: "owner" },
  flagged: [],
  moving: [],
  live: { state: "skipped" },
  roomTasksRead: true,
  gaps: noGaps,
  ...over,
});

/** Every gap Today can have, all in another room. */
const elsewhere = (): Partial<Attention> => ({
  failedRooms: 1,
  fullRooms: 1,
  uncheckedRooms: 1,
  approvals: { state: "read", items: [], failedRooms: 1, fullRooms: 1, uncheckedRooms: 1 },
  live: { state: "read", notLive: [], goingLive: [], failed: 1, unchecked: 1, failedRooms: 1, uncheckedRooms: 1 },
  gaps: {
    reviewsFailed: ["ws_other"],
    reviewsFull: ["ws_other"],
    reviewsUnchecked: ["ws_other"],
    approvalsFailed: ["ws_other"],
    approvalsFull: ["ws_other"],
    approvalsUnchecked: ["ws_other"],
    liveFailed: ["ws_other"],
    liveUnchecked: ["ws_other"],
    liveFailedRooms: ["ws_other"],
    liveUncheckedRooms: ["ws_other"],
  },
});

/** The same gaps, all in the room Today is scoped to. */
const here = (): Partial<Attention> => {
  const over = elsewhere();
  return { ...over, gaps: Object.fromEntries(Object.keys(over.gaps!).map((key) => [key, ["ws_here"]])) as Gaps };
};

const CAUGHT_UP = /You're all caught up/;
const NOTES = [/Couldn't check/, /more submissions/, /wasn't checked|weren't checked/, /more releases waiting/, /approved task/];

const show = (over: Partial<Attention>, room: typeof ROOM | null = ROOM) => render(<AttentionScreen attention={attention(over)} me="per_me" names={{}} room={room} />);

beforeEach(() => setUrl("/attention?room=ws_here"));

describe("scopeAttention", () => {
  it("narrows every count to the scoped room, and says so", () => {
    const scoped = scopeAttention(attention(elsewhere()), "ws_here");
    expect(scoped.here).toBe(true);
    expect(scoped.attention).toMatchObject({ failedRooms: 0, fullRooms: 0, uncheckedRooms: 0, approvals: { failedRooms: 0, fullRooms: 0, uncheckedRooms: 0 }, live: { failed: 0, unchecked: 0, failedRooms: 0, uncheckedRooms: 0 } });
    expect(scopeAttention(attention(here()), "ws_here").attention).toMatchObject({ failedRooms: 1, fullRooms: 1, uncheckedRooms: 1, approvals: { failedRooms: 1, fullRooms: 1, uncheckedRooms: 1 }, live: { failed: 1, unchecked: 1, failedRooms: 1, uncheckedRooms: 1 } });
  });

  it("counts each approved task of this room whose check failed", () => {
    const over = elsewhere();
    const scoped = scopeAttention(attention({ ...over, live: { state: "read", notLive: [], goingLive: [], failed: 3, unchecked: 0, failedRooms: 0, uncheckedRooms: 0 }, gaps: { ...noGaps, liveFailed: ["ws_here", "ws_other", "ws_here"] } }), "ws_here");
    expect(scoped.attention.live).toMatchObject({ failed: 2 });
  });

  it("changes nothing unscoped, or without the rooms behind the counts", () => {
    const all = attention(elsewhere());
    expect(scopeAttention(all, null)).toEqual({ attention: all, here: false });
    const old = attention({ ...elsewhere(), gaps: undefined });
    expect(scopeAttention(old, "ws_here")).toEqual({ attention: old, here: false });
  });

  it("leaves a failed listing or approvals read alone: those aren't any one room's", () => {
    const failed = attention({ reviews: null, approvals: { state: "failed" } });
    expect(scopeAttention(failed, "ws_here").attention).toMatchObject({ reviews: null, approvals: { state: "failed" } });
  });
});

describe("Today scoped to a room", () => {
  it("says nothing about what it couldn't read in other rooms, and is all caught up", () => {
    show(elsewhere());
    for (const note of NOTES) expect(screen.queryByText(note)).toBeNull();
    expect(screen.getByText(CAUGHT_UP)).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Nothing needs you" })).toBeInTheDocument();
  });

  it("names this workroom when the gap is here, and doesn't say it's all caught up", () => {
    show(here());
    expect(screen.getByText(/Couldn't check this workroom, so there may be more reviews/)).toBeInTheDocument();
    expect(screen.getByText(/This workroom has more submissions/)).toBeInTheDocument();
    expect(screen.getByText(/This one wasn't checked, so open it from Your workrooms/)).toBeInTheDocument();
    expect(screen.getByText(/Couldn't check this workroom, so more releases may be waiting/)).toBeInTheDocument();
    expect(screen.getByText(/This workroom has more releases waiting/)).toBeInTheDocument();
    expect(screen.getByText(/Checked your first workrooms for releases only. This one wasn't checked./)).toBeInTheDocument();
    expect(screen.getByText(/Couldn't check whether 1 approved task is live/)).toBeInTheDocument();
    expect(screen.getByText(/Couldn't check this workroom for approved work/)).toBeInTheDocument();
    expect(screen.getByText(/This workroom wasn't checked for approved work that isn't live yet. Its Ship lists it./)).toBeInTheDocument();
    expect(screen.queryByText(/\d workrooms?\b/)).toBeNull();
    expect(screen.queryByText(CAUGHT_UP)).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Today" })).toBeInTheDocument();
  });

  it("All workrooms says every room's gaps, counted as before", () => {
    setUrl("/attention?room=ws_here&show=all");
    show(elsewhere());
    expect(screen.getByText(/Couldn't check 1 workroom, so there may be more reviews/)).toBeInTheDocument();
    expect(screen.getByText(/1 workroom has more submissions/)).toBeInTheDocument();
    expect(screen.getByText(/Couldn't check 1 workroom, so more releases may be waiting/)).toBeInTheDocument();
    expect(screen.queryByText(CAUGHT_UP)).toBeNull();
  });

  it("words a Runner rules gap it can't place as about your workrooms, which may or may not include this one", () => {
    show({ runnerRules: { state: "read", rows: [], sites: [], sitesLeftOut: 0, incomplete: true, truncated: true } });
    expect(screen.getByText("Some of your workrooms didn't answer, so Runner rules holding your agents there may be missing. Today can't tell whether this workroom is one of them.")).toBeInTheDocument();
    expect(screen.getByText("Checked Runner rules in your first workrooms only, so some agents they hold may be missing. Today can't tell whether this workroom was checked.")).toBeInTheDocument();
    // Today can't tell, so it never says it's all caught up.
    expect(screen.queryByText(CAUGHT_UP)).toBeNull();
  });

  it("keeps the unscoped Runner rules wording on All workrooms", () => {
    setUrl("/attention?room=ws_here&show=all");
    show({ runnerRules: { state: "read", rows: [], sites: [], sitesLeftOut: 0, incomplete: true, truncated: false } });
    expect(screen.getByText("Some workrooms didn't answer, so Runner rules holding your agents there may be missing.")).toBeInTheDocument();
  });
});
