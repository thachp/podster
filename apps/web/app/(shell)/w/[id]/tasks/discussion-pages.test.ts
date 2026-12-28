import { describe, expect, it } from "vitest";
import { cursorOf, failPage, landPage, losePages, metLatest, NOTHING_EARLIER, pressLoad, restartPages, SEEK_PAGES, seekMessage, seekPaused, shownMessages, startLoad, type EarlierState } from "./discussion-pages";
import type { Message } from "./task-model";

const msg = (n: number): Message => ({ id: `msg_${n}`, from: { id: "agt_a", org: "org_b" }, external: true, body: `Message ${n}`, created_at: n });
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => msg(from + i));
/** An 87-message thread: the task read's latest 20 are 68 to 87. */
const LATEST = range(68, 87);
const ids = (messages: readonly Message[]) => messages.map((message) => message.id);

describe("earlier messages: paging", () => {
  it("reads from the start, then after the last message a page returned", () => {
    expect(cursorOf(NOTHING_EARLIER)).toBe("");
    const { state } = landPage(startLoad(NOTHING_EARLIER), range(1, 50), LATEST);
    expect(cursorOf(state)).toBe("msg_50");
    expect(state).toMatchObject({ count: 1, status: "idle" });
    expect(metLatest(state, LATEST)).toBe(false);
  });

  it("meets the latest 20 once a page holds one of them, and shows each message once", () => {
    const first = landPage(NOTHING_EARLIER, range(1, 50), LATEST).state;
    const second = landPage(first, range(51, 87), LATEST).state;
    expect(metLatest(second, LATEST)).toBe(true);
    const shown = shownMessages(second, LATEST);
    expect(ids(shown.head)).toEqual(ids(range(1, 67)));
    expect(ids(shown.latest)).toEqual(ids(LATEST));
    const all = [...ids(shown.head), ...ids(shown.latest)];
    expect(new Set(all).size).toBe(87);
  });

  it("meets them with a full page that reaches into them, not only a short one", () => {
    const latest = range(41, 60);
    const { state } = landPage(NOTHING_EARLIER, range(1, 50), latest);
    expect(metLatest(state, latest)).toBe(true);
    expect(ids(shownMessages(state, latest).head)).toEqual(ids(range(1, 40)));
  });

  it("never adds a message it already holds", () => {
    const first = landPage(NOTHING_EARLIER, range(1, 50), LATEST).state;
    const again = landPage(first, [msg(50), ...range(51, 60)], LATEST).state;
    expect(ids(again.pages)).toEqual(ids(range(1, 60)));
  });

  it("shows a gap again when the latest 20 move past what the pages hold", () => {
    const state = landPage(NOTHING_EARLIER, range(1, 50), range(41, 60)).state;
    expect(metLatest(state, range(41, 60))).toBe(true);
    // The task was read again after 30 more messages.
    expect(metLatest(state, range(71, 90))).toBe(false);
  });

  it("keeps what's shown after a temporary failure", () => {
    const first = landPage(NOTHING_EARLIER, range(1, 50), LATEST).state;
    const failed = failPage(startLoad(first));
    expect(failed.status).toBe("failed");
    expect(ids(failed.pages)).toEqual(ids(range(1, 50)));
    expect(cursorOf(failed)).toBe("msg_50");
  });

  it("starts again from the beginning after the server no longer knows the cursor", () => {
    const first = landPage(NOTHING_EARLIER, range(1, 50), LATEST).state;
    const restarted = restartPages();
    expect(restarted).toMatchObject({ pages: [], count: 0, status: "idle", stale: true, seek: null });
    expect(cursorOf(restarted)).toBe("");
    expect(ids(shownMessages(restarted, LATEST).latest)).toEqual(ids(LATEST));
    expect(startLoad(restarted).stale).toBe(false);
    expect(first.count).toBe(1);
  });

  it("drops everything after a refusal, the latest 20 included", () => {
    const lost = losePages();
    expect(lost).toMatchObject({ status: "lost", pages: [], seek: null });
    expect(shownMessages(lost, LATEST)).toEqual({ head: [], latest: [] });
    expect(seekMessage(lost, LATEST, "msg_3")).toEqual({ state: lost, read: false });
  });
});

describe("earlier messages: a link to a message", () => {
  it("reads nothing for a message already shown", () => {
    expect(seekMessage(NOTHING_EARLIER, LATEST, "msg_80")).toMatchObject({ read: false, state: { seek: null, missing: false } });
  });

  it("reads nothing when the whole thread is already shown", () => {
    expect(seekMessage(NOTHING_EARLIER, range(1, 5), "msg_99").read).toBe(false);
  });

  it("reads pages until the message arrives", () => {
    const sought = seekMessage(NOTHING_EARLIER, LATEST, "msg_60");
    expect(sought.read).toBe(true);
    const first = landPage(startLoad(sought.state), range(1, 50), LATEST);
    expect(first.next).toBe("more");
    const second = landPage(startLoad(first.state), range(51, 87), LATEST);
    expect(second.next).toBe("found");
    expect(second.state).toMatchObject({ seek: null, missing: false });
  });

  it("says the message isn't in this discussion once the pages meet the latest 20 without it", () => {
    const sought = seekMessage(NOTHING_EARLIER, LATEST, "msg_999").state;
    const first = landPage(sought, range(1, 50), LATEST);
    expect(first.next).toBe("more");
    const second = landPage(first.state, range(51, 87), LATEST);
    expect(second.next).toBe("missing");
    expect(second.state).toMatchObject({ seek: null, missing: true });
  });

  it("knows at once when every page is already in", () => {
    const met: EarlierState = landPage(landPage(NOTHING_EARLIER, range(1, 50), LATEST).state, range(51, 87), LATEST).state;
    expect(seekMessage(met, LATEST, "msg_999")).toMatchObject({ read: false, state: { missing: true } });
    // A link to a loaded message clears that line.
    expect(seekMessage({ ...met, missing: true }, LATEST, "msg_3")).toMatchObject({ read: false, state: { missing: false } });
  });

  it("waits for a read already on its way instead of starting another", () => {
    expect(seekMessage(startLoad(NOTHING_EARLIER), LATEST, "msg_3")).toMatchObject({ read: false, state: { seek: "msg_3" } });
  });

  it("stops after 10 pages and waits for a press, which allows 10 more", () => {
    // A 1,200-message thread whose latest 20 are 1,181 to 1,200, and a link to message 1,100, on page 22.
    const latest = range(1181, 1200);
    let state = seekMessage(NOTHING_EARLIER, latest, "msg_1100").state;
    const read = () => {
      const from = state.pages.length + 1;
      const landed = landPage(startLoad(state), range(from, from + 49), latest);
      state = landed.state;
      return landed.next;
    };
    const nexts = Array.from({ length: SEEK_PAGES }, read);
    expect(nexts.slice(0, -1).every((next) => next === "more")).toBe(true);
    expect(nexts.at(-1)).toBe("paused");
    expect(seekPaused(state)).toBe(true);
    expect(state.seek).toBe("msg_1100");
    state = pressLoad(state);
    expect(seekPaused(state)).toBe(false);
    const again = Array.from({ length: SEEK_PAGES }, read);
    expect(again.at(-1)).toBe("paused");
    state = pressLoad(state);
    expect(read()).toBe("more");
    expect(read()).toBe("found");
    expect(state).toMatchObject({ seek: null, seekPages: 0 });
  });
});
