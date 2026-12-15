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

  // Since ruling 110 the read names every kind, Ideas notices and test reports included, and they count. An Ideas notice
  // without its idea's ID has nowhere to lead, so Notifications leaves it out, and so does the count.
  const idea = (index: number, over: Partial<NotificationItem> = {}) => item({ id: `ntf_idea_${index}`, kind: "idea_submitted", task_id: null, ...over });

  it("is exact without a later page, and counts Ideas notices and test reports as Notifications shows them", () => {
    expect(badgeOf(ok({ items: [item(), item({ id: "ntf_2" }), item({ id: "ntf_3" })], incomplete: false }))).toEqual({ count: 3, more: false });
    expect(badgeOf(ok({ items: [item(), idea(1, { idea_id: "idea_1" }), item({ id: "ntf_t", kind: "test_report" })], incomplete: false }))).toEqual({ count: 3, more: false });
    expect(badgeOf(ok({ items: [item(), idea(1)], incomplete: false }))).toEqual({ count: 1, more: false });
  });

  it("stays a lower bound when a short page still has a cursor, and zero with a cursor still hides", () => {
    // The API stops after five reads of rooms that hide everything, and its cursor may lead to nothing visible.
    expect(badgeOf(ok({ items: [item()], incomplete: false, next_before: 9 }))).toEqual({ count: 1, more: true });
    expect(badgeOf(ok({ items: [], incomplete: false, next_before: 9 }))).toEqual({ count: 0, more: true });
  });

  it("is unknown when the read failed, answered nothing usable, or a room didn't answer and nothing is visible", () => {
    expect(badgeOf({ ok: false, status: 503, code: "unavailable" })).toBeNull();
    expect(badgeOf({ ok: true, data: null as unknown as NotificationPage })).toBeNull();
    expect(badgeOf(ok({ items: [], incomplete: true }))).toBeNull();
    // Something visible is still a count, even when another room didn't answer.
    expect(badgeOf(ok({ items: [item()], incomplete: true }))).toEqual({ count: 1, more: false });
  });

  it("reads one page of at most 50 unread, of the kinds Notifications shows only", () => {
    expect(BADGE_PATH).toBe("/api/v1/notifications?view=unread&limit=50&kinds=mention%2Creview_request%2Capproval%2Cwork_log_review%2Cpayment_fund%2Cpayment_release%2Cpayment_failed%2Cidea_submitted%2Cidea_accepted%2Cidea_rejected%2Cidea_duplicate%2Cidea_reopened%2Ctest_report");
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
