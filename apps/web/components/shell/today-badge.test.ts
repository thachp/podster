import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NotificationItem, NotificationPage } from "@/app/(shell)/notifications/notifications-model";
import { BADGE_PATH, badgeOf, FOCUS_MS, notificationsChanged, useTodayBadge } from "./today-badge";

const item = (over: Partial<NotificationItem> = {}): NotificationItem => ({ id: "ntf_1", kind: "mention", workspace_id: "ws_1", task_id: "tsk_1", release_id: null, actor_id: "agt_1", created_at: 1, read: false, done: false, ...over });
const ok = (page: NotificationPage) => ({ ok: true as const, data: page });

describe("badgeOf (issue 888, ruling 18)", () => {
  it("counts the unread items Notifications would show", () => {
    expect(badgeOf(ok({ items: [item(), item({ id: "ntf_2", kind: "approval", task_id: null, release_id: "rel_1" })], incomplete: false }))).toEqual({ count: 2, more: false });
    // A kind the page doesn't know, or one missing the ID its link needs, is left out there, so it isn't counted here.
    expect(badgeOf(ok({ items: [item(), item({ id: "ntf_2", kind: "other" as NotificationItem["kind"] }), item({ id: "ntf_3", task_id: null })], incomplete: false }))).toEqual({ count: 1, more: false });
    // Read or done items never count, whatever a view returned.
    expect(badgeOf(ok({ items: [item({ read: true }), item({ id: "ntf_2", done: true })], incomplete: false }))).toEqual({ count: 0, more: false });
  });

  it("says there are more when the page has a cursor after it", () => {
    expect(badgeOf(ok({ items: Array.from({ length: 50 }, (_, index) => item({ id: `ntf_${index}` })), incomplete: false, next_before: 9 }))).toEqual({ count: 50, more: true });
  });

  // Architect ruling 2026-12-12: the count is a lower bound. An unread page holds only unread items, but idea_* notices are
  // left out here, and the API can answer a short page with a cursor after it.
  const idea = (index: number) => item({ id: `ntf_idea_${index}`, kind: "idea_submitted" as NotificationItem["kind"], task_id: null });

  it("stays a lower bound when hidden idea notices fill the rest of a page with more after it", () => {
    const page = [item({ id: "ntf_1" }), item({ id: "ntf_2" }), item({ id: "ntf_3" }), ...Array.from({ length: 47 }, (_, index) => idea(index))];
    expect(badgeOf(ok({ items: page, incomplete: false, next_before: 9 }))).toEqual({ count: 3, more: true });
    // A short page with a cursor after it is a lower bound too.
    expect(badgeOf(ok({ items: [item(), idea(1)], incomplete: false, next_before: 9 }))).toEqual({ count: 1, more: true });
    // Without a later page the count is exact.
    expect(badgeOf(ok({ items: [item(), idea(1)], incomplete: false }))).toEqual({ count: 1, more: false });
  });

  it("is zero, which hides, when only hidden idea notices are on the page, even with a later page", () => {
    const page = Array.from({ length: 50 }, (_, index) => idea(index));
    expect(badgeOf(ok({ items: page, incomplete: false, next_before: 9 }))).toEqual({ count: 0, more: true });
    expect(badgeOf(ok({ items: page, incomplete: false }))).toEqual({ count: 0, more: false });
  });

  it("is unknown when the read failed, answered nothing usable, or a room didn't answer and nothing is visible", () => {
    expect(badgeOf({ ok: false, status: 503, code: "unavailable" })).toBeNull();
    expect(badgeOf({ ok: true, data: null as unknown as NotificationPage })).toBeNull();
    expect(badgeOf(ok({ items: [], incomplete: true }))).toBeNull();
    // Something visible is still a count, even when another room didn't answer.
    expect(badgeOf(ok({ items: [item()], incomplete: true }))).toEqual({ count: 1, more: false });
  });

  it("reads one page of at most 50 unread", () => {
    expect(BADGE_PATH).toBe("/api/v1/notifications?view=unread&limit=50");
  });
});

describe("useTodayBadge", () => {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ items: [item()], incomplete: false }), { headers: { "content-type": "application/json" } }));
  beforeEach(() => {
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("reads once on mount, again on a mark and a new organization, and on focus at most once in a while", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const { result, rerender } = renderHook(({ org }) => useTodayBadge(org), { initialProps: { org: "org_1" as string | null } });
    await waitFor(() => expect(result.current).toEqual({ count: 1, more: false }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(BADGE_PATH);

    act(() => notificationsChanged());
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Focus soon after a read asks nothing; once a while has passed, it reads again.
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    now.mockReturnValue(1_000_000 + FOCUS_MS);
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(fetchMock).toHaveBeenCalledTimes(3);

    rerender({ org: "org_2" });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    now.mockRestore();
  });

  it("clears the count when a later read fails, rather than keeping a stale one", async () => {
    const { result } = renderHook(() => useTodayBadge("org_1"));
    await waitFor(() => expect(result.current).toEqual({ count: 1, more: false }));
    fetchMock.mockImplementationOnce(async () => {
      throw new TypeError("offline");
    });
    act(() => notificationsChanged());
    await waitFor(() => expect(result.current).toBeNull());
  });
});
