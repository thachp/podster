import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOTIFICATIONS_CHANGED } from "@/components/shell/today-badge";
import { routerCalls } from "@/test/next-navigation";
import { NotificationsList, type ShownItem } from "./notifications-list";
import type { NotificationItem } from "./notifications-model";

// Issue 790: marking goes through the real client command, so what reaches the network is what the API is sent.

const item = (over: Partial<NotificationItem>): NotificationItem => ({ id: "ntf_1", kind: "review_request", workspace_id: "ws_1", task_id: "tsk_1", release_id: null, actor_id: "agt_coder", created_at: 1_790_000_000_000, read: false, done: false, ...over });
const shownOf = (items: NotificationItem[]): ShownItem[] => items.map((i) => ({ item: i, actor: "Coding Agent", room: "Customer order tracker" }));

const sent: { url: string; init: RequestInit }[] = [];
beforeEach(() => {
  sent.length = 0;
  routerCalls.refresh = 0;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { "content-type": "application/json" } });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("marking a notification", () => {
  it("sends an Idempotency-Key with every mark, a new one for each intent", async () => {
    render(<NotificationsList shown={shownOf([item({})])} />);
    fireEvent.click(screen.getByRole("button", { name: "Mark read" }));
    await waitFor(() => expect(routerCalls.refresh).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(routerCalls.refresh).toBe(2));
    expect(sent.map((s) => [s.url, s.init.method, JSON.parse(String(s.init.body))])).toEqual([
      ["/api/v1/notifications/mark", "POST", { ids: ["ntf_1"], read: true }],
      ["/api/v1/notifications/mark", "POST", { ids: ["ntf_1"], done: true }],
    ]);
    const keys = sent.map((s) => (s.init.headers as Record<string, string>)["idempotency-key"]);
    for (const key of keys) expect(key).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(keys).size).toBe(2);
  });

  it("keeps keyboard focus in the list when the pressed button goes", async () => {
    const { rerender } = render(<NotificationsList shown={shownOf([item({}), item({ id: "ntf_2" })])} />);
    const done = screen.getAllByRole("button", { name: "Done" })[0];
    done.focus();
    fireEvent.click(done);
    await waitFor(() => expect(routerCalls.refresh).toBe(1));
    // Done takes it out of the inbox: focus goes to the row that took its place.
    rerender(<NotificationsList shown={shownOf([item({ id: "ntf_2" })])} />);
    expect(document.activeElement).toBe(screen.getByRole("listitem"));

    // Mark read keeps the row: focus goes to its first control, since the pressed one changed its name.
    fireEvent.click(screen.getByRole("button", { name: "Mark read" }));
    await waitFor(() => expect(routerCalls.refresh).toBe(2));
    rerender(<NotificationsList shown={shownOf([item({ id: "ntf_2", read: true })])} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Mark unread" }));

    // The last row marked done leaves the list itself focused, never the page body.
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(routerCalls.refresh).toBe(3));
    rerender(<NotificationsList shown={[]} />);
    expect(document.activeElement).toBe(screen.getByRole("list", { name: "Notification items" }));
  });

  it("tells the Sidebar's Today count to read again after a mark the server took, and not after one it refused (issue 888)", async () => {
    const heard = vi.fn();
    window.addEventListener(NOTIFICATIONS_CHANGED, heard);
    try {
      render(<NotificationsList shown={shownOf([item({})])} />);
      fireEvent.click(screen.getByRole("button", { name: "Mark read" }));
      await waitFor(() => expect(routerCalls.refresh).toBe(1));
      expect(heard).toHaveBeenCalledTimes(1);
      vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { code: "rate_limited" } }), { status: 429, headers: { "content-type": "application/json" } }));
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      await screen.findByRole("alert");
      expect(heard).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(NOTIFICATIONS_CHANGED, heard);
    }
  });
});
