import { describe, expect, it } from "vitest";
import { updatesOf, workLogNoticesOf } from "../attention/today-model";
import { headlineOf, linkOf, shownItems, WORK_LOG_REVIEW, type NotificationItem } from "./notifications-model";

// The controller's work-log notification (issue 980): shown like a review request, naming its task, and opening it.

const item = (over: Partial<NotificationItem> = {}): NotificationItem => ({ id: "ntf_1", kind: WORK_LOG_REVIEW, workspace_id: "ws_1", task_id: "tsk_1", release_id: null, actor_id: "agt_a", created_at: 1, read: false, done: false, ...over });

describe("a work_log_review notification", () => {
  it("is shown when it names a task, with the demo's ask and a link to the task", () => {
    expect(shownItems({ items: [item(), item({ id: "ntf_2", task_id: null })], incomplete: false }).map((n) => n.id)).toEqual(["ntf_1"]);
    expect(headlineOf(item(), "Notes Agent")).toBe("A work log to check before it's shared");
    expect(linkOf(item())).toEqual({ href: "/w/ws_1/tasks/tsk_1/work-log", label: "Review work log" });
  });

  it("leaves out a kind this page doesn't know", () => {
    expect(shownItems({ items: [item({ kind: "something_new" as never })], incomplete: false })).toEqual([]);
  });
});

describe("Today's work log card", () => {
  it("is a card, one a task, unread only, and never listed again among the updates", () => {
    const page = { items: [item(), item({ id: "ntf_2" }), item({ id: "ntf_3", task_id: "tsk_2", read: true }), item({ id: "ntf_4", kind: "mention" })], incomplete: false };
    expect(workLogNoticesOf(page).map((n) => n.id)).toEqual(["ntf_1"]);
    expect(updatesOf(page).items.map((n) => n.id)).toEqual(["ntf_4"]);
  });
});
