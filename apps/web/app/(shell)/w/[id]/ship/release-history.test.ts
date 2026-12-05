import { describe, expect, it } from "vitest";
import { canGoBack, failedStep, historyAt, leftAt, historyRead, historyTime, liveHeading, parseReleaseList, releaseFailureWords, releaseHistory, releaseNow, stepAt, stillLive, taskHistory, type ReleaseRecord } from "./release-history";
import { shipTaskOf, type ShipTask } from "./ship-model";

// `listReleases` (2026-11-29), read for shape, and History's rows from it.

const SHA = (c: string) => c.repeat(40);
const ID = (n: number) => `rel_${n.toString(16).padStart(32, "0")}`;
const wire = (n: number, state: string, served = false, extra: Record<string, unknown> = {}) => ({ id: ID(n), number: n, task_id: "tsk_a", commit_sha: SHA("b"), state, served, requested_at: n, approved_at: null, finished_at: null, rollback_to: null, failure_code: null, ...extra });
const records = (...rows: ReturnType<typeof wire>[]) => parseReleaseList({ releases: rows, next_cursor: null })!.releases;

describe("listReleases, read", () => {
  it("takes each record as the server gave it", () => {
    expect(parseReleaseList({ releases: [wire(2, "served", true, { approved_at: 5, rollback_to: ID(1) })], next_cursor: ID(2) })).toEqual({
      releases: [{ id: ID(2), number: 2, taskId: "tsk_a", commitSha: SHA("b"), state: "served", served: true, requestedAt: 2, approvedAt: 5, servedAt: null, finishedAt: null, rollbackTo: ID(1), failureCode: null }],
      more: true,
    });
    expect(parseReleaseList({ releases: [wire(1, "failed", false, { number: null, task_id: null })], next_cursor: null })?.releases[0]).toMatchObject({ number: null, taskId: null });
  });

  it("makes a page with any odd record a failed read, never a shorter history", () => {
    for (const odd of [{ state: "live" }, { number: 0 }, { number: "1" }, { id: "rel_x" }, { commit_sha: "abc" }, { served: "yes" }, { rollback_to: "r1" }, { approved_at: "now" }, { served_at: "then" }]) {
      expect(parseReleaseList({ releases: [wire(1, "served"), { ...wire(2, "replaced"), ...odd }], next_cursor: null }), JSON.stringify(odd)).toBeNull();
    }
    expect(parseReleaseList({ releases: "none", next_cursor: null })).toBeNull();
    expect(parseReleaseList({ releases: [] })).toBeNull();
    expect(historyRead({ ok: true, data: { releases: [{}], next_cursor: null } })).toEqual({ kind: "failed" });
    expect(historyRead({ ok: false, status: 403, code: "not_allowed" })).toEqual({ kind: "tasks", rows: [], checked: 0, failed: false, records: [] });
    expect(historyRead({ ok: false, status: 404, code: "not_found" }, [], true)).toEqual({ kind: "tasks", rows: [], checked: 0, failed: true, records: [] });
    expect(historyRead({ ok: false, status: 500, code: "internal_error" })).toEqual({ kind: "failed" });
    expect(historyRead(null)).toBeNull();
  });
});

describe("releaseHistory", () => {
  it("keeps what went live, is on its way, left, failed or was declined, live first then the server's order; nothing waiting for approval", () => {
    const rows = releaseHistory(records(wire(8, "declined"), wire(7, "awaiting_approval"), wire(6, "uploading"), wire(5, "awaiting_confirmation"), wire(4, "failed"), wire(3, "unpublished"), wire(2, "served", true), wire(1, "replaced")));
    expect(rows.map((row) => [row.release.number, row.kind])).toEqual([
      [2, "live"],
      [8, "declined"],
      [6, "going"],
      [5, "going"],
      [4, "failed"],
      [3, "unpublished"],
      [1, "replaced"],
    ]);
    expect(rows.filter(canGoBack).map((row) => row.release.number)).toEqual([3, 1]);
  });

  it("says Live only by served, whatever the state is called", () => {
    expect(releaseHistory(records(wire(1, "replaced", true)))[0].kind).toBe("live");
    expect(releaseHistory(records(wire(1, "served", false)))).toEqual([]);
  });

  it("times a row by when it went live, else its end, then its approval, then its request, in UTC", () => {
    const at = (extra: Record<string, unknown>) => historyAt(records(wire(1, "failed", false, extra))[0] as ReleaseRecord);
    expect([at({ finished_at: 30, approved_at: 20 }), at({ approved_at: 20 }), at({})]).toEqual([30, 20, 1]);
    // Issue 951's staging check: a release that went live is timed by that, never by when it was asked for or replaced.
    const [live, replaced, off] = releaseHistory(records(wire(3, "served", true, { approved_at: 20, served_at: 25 }), wire(2, "replaced", false, { approved_at: 10, served_at: 12, finished_at: 25 }), wire(1, "unpublished", false, { served_at: 5, finished_at: 8 })));
    expect([historyAt(live.release), historyAt(replaced.release), historyAt(off.release)]).toEqual([25, 12, 5]);
    expect([leftAt(live), leftAt(replaced), leftAt(off)]).toEqual([null, 25, 8]);
    // A server from before `served_at`: the end is the row's own time, and isn't said twice.
    const [old] = releaseHistory(records(wire(1, "replaced", false, { finished_at: 8 })));
    expect([historyAt(old.release), leftAt(old)]).toEqual([8, null]);
    expect(historyTime(Date.UTC(2026, 0, 3, 9, 5))).toBe("Jan 3, 9:05 AM UTC");
  });
});

describe("taskHistory, where the list isn't answered", () => {
  const task = (id: string, release: unknown): ShipTask =>
    shipTaskOf({ id, title: id }, { ok: true, data: { merge: { state: "succeeded", reason: null, observed_at: 1, sha: SHA("a"), requested_by: null }, release } }) as ShipTask;
  const rel = (state: string, served: boolean, observed_at: number) => ({ exists: true, release_id: ID(observed_at), commit_sha: SHA("b"), state, observed_at, failure_code: null, served, result_url: null, waiting: null });

  it("keeps each checked task's latest release that went live, left, failed or was declined, live first then newest", () => {
    const rows = taskHistory([task("old", rel("replaced", false, 10)), task("waiting", rel("awaiting_approval", false, 50)), task("failed", rel("failed", false, 40)), task("live", rel("served", true, 20)), task("off", rel("unpublished", false, 30)), task("none", { exists: false })]);
    expect(rows.map((row) => [row.release.taskId, row.kind, row.release.number])).toEqual([
      ["live", "live", null],
      ["failed", "failed", null],
      ["off", "unpublished", null],
      ["old", "replaced", null],
    ]);
    expect(rows.filter(canGoBack).map((row) => row.release.taskId)).toEqual(["off", "old"]);
    expect(historyAt(rows[3].release)).toBe(10);
  });
});

describe("releaseNow, the top of Releases", () => {
  const list = (...rows: ReturnType<typeof wire>[]) => historyRead({ ok: true, data: { releases: rows, next_cursor: null } });
  const app = (releaseId: string | null, hosts: { host: string; kind: "default" | "custom" }[]) => ({ kind: "app" as const, app: { live: releaseId !== null, releaseId, kind: releaseId ? ("static" as const) : null, store: { exists: false, state: null }, hosts } });

  it("names the served release live, its host from getRoomApp only for that same release, custom domain first, and Go back to the newest one replaced", () => {
    const now = releaseNow(list(wire(4, "awaiting_confirmation", true, { finished_at: 40 }), wire(3, "replaced", false, { commit_sha: SHA("c") }), wire(2, "replaced", false, { commit_sha: SHA("d") })), [], app(ID(4), [{ host: "k3.apps.example", kind: "default" }, { host: "shop.example.com", kind: "custom" }]));
    expect(now.live).toMatchObject({ release: { number: 4 }, againOf: null, link: "https://shop.example.com/", host: "shop.example.com" });
    expect(liveHeading(now.live!)).toBe("Release 4 is live");
    expect(now.goBackTo?.number).toBe(3);
    expect([now.going, now.failed, now.takenOff]).toEqual([null, null, null]);
    expect(releaseNow(list(wire(4, "awaiting_confirmation", true)), [], app(ID(9), [{ host: "k3.apps.example", kind: "default" }])).live).toMatchObject({ link: null, host: null });
  });

  it("takes the live address from the task read's https result_url for that release, and never another scheme", () => {
    const task = (url: string) =>
      shipTaskOf({ id: "tsk_a", title: "A" }, { ok: true, data: { merge: { state: "succeeded", sha: SHA("b"), observed_at: 1 }, release: { exists: true, release_id: ID(1), commit_sha: SHA("b"), state: "served", observed_at: 1, failure_code: null, served: true, result_url: url, waiting: null } } }) as ShipTask;
    expect(releaseNow(list(wire(1, "served", true)), [task("https://k3.apps.example/")]).live).toMatchObject({ link: "https://k3.apps.example/", host: "k3.apps.example" });
    expect(releaseNow(list(wire(1, "served", true)), [task("javascript:alert(1)")]).live).toMatchObject({ link: null, host: null });
  });

  it("says a release on its way, at the step its state says, and offers no Go back meanwhile", () => {
    const now = releaseNow(list(wire(5, "uploading"), wire(4, "served", true), wire(3, "replaced", false, { commit_sha: SHA("c") })));
    expect(now.going?.release.number).toBe(5);
    expect(now.goBackTo).toBeNull();
    const at = (state: string, extra: Record<string, unknown> = {}) => stepAt(records(wire(1, state, false, extra))[0]);
    expect([at("queued"), at("uploading"), at("uncertain"), at("awaiting_confirmation")]).toEqual([0, 1, 1, 3]);
    expect([at("uploading", { rollback_to: ID(2) }), at("awaiting_confirmation", { rollback_to: ID(2) })]).toEqual([0, 1]);
    // Waiting for approval or declined isn't a release that moved.
    expect(releaseNow(list(wire(6, "awaiting_approval"), wire(5, "declined"), wire(4, "served", true))).going).toBeNull();
  });

  it("says the newest release that moved didn't go live, with its code in words, and only then", () => {
    const now = releaseNow(list(wire(5, "failed", false, { failure_code: "release_marker_missing" }), wire(4, "served", true)));
    expect(now.failed).toMatchObject({ number: 5, failureCode: "release_marker_missing" });
    expect(releaseFailureWords("release_marker_missing")).toBe("the new version didn't answer on the app's address in time");
    expect(releaseFailureWords("release_too_large")).toBe("the app is larger than Podster serves");
    expect(releaseFailureWords("release_candidate_stale")).toBe("a newer merge reached the repository after it was asked for, so it would have left that work out");
    expect(releaseFailureWords("release_would_discard_live")).toBe("it would have removed what was live");
    expect(releaseFailureWords("release_branch_unexpected")).toBe("the release branch on GitHub wasn't where Podster left it");
    expect(releaseFailureWords("some_new_code")).toBe("reason code some_new_code");
    expect([failedStep("release_marker_missing"), failedStep("release_upload_attempts"), failedStep("some_new_code"), failedStep(null)]).toEqual([3, 1, null, null]);
    expect(releaseNow(list(wire(6, "served", true), wire(5, "failed"))).failed).toBeNull();
    // A code outside the server's character set is dropped, never shown.
    expect(records(wire(1, "failed", false, { failure_code: "<b>x</b>" }))[0].failureCode).toBeNull();
    expect(records(wire(1, "replaced", false, { failure_code: "release_too_large" }))[0].failureCode).toBeNull();
  });

  it("after a go-back, says the release put back is live again and the one it replaced is off the live site, with no Go back", () => {
    const now = releaseNow(list(wire(5, "served", true, { rollback_to: ID(3), commit_sha: SHA("c") }), wire(4, "replaced"), wire(3, "replaced", false, { commit_sha: SHA("c") })));
    expect(liveHeading(now.live!)).toBe("Release 3 is live again");
    expect(now.takenOff?.number).toBe(4);
    expect(now.goBackTo).toBeNull();
    // Not once something newer moved.
    expect(releaseNow(list(wire(6, "failed"), wire(5, "served", true, { rollback_to: ID(3) }), wire(4, "replaced"))).takenOff).toBeNull();
  });

  it("never says the go-back's own target, or a release taken off when release was switched off, is off the live site", () => {
    // r3 replaced by r4, r4 taken off, then a go-back to r3 serves r5.
    const toThree = releaseNow(list(wire(5, "served", true, { rollback_to: ID(3) }), wire(4, "unpublished"), wire(3, "replaced")));
    expect(liveHeading(toThree.live!)).toBe("Release 3 is live again");
    expect(toThree.takenOff).toBeNull();
    // The same history, going back to r2 instead: r4 left by being taken off, not by the go-back.
    const toTwo = releaseNow(list(wire(5, "served", true, { rollback_to: ID(2) }), wire(4, "unpublished"), wire(3, "replaced"), wire(2, "replaced")));
    expect(liveHeading(toTwo.live!)).toBe("Release 2 is live again");
    expect(toTwo.takenOff).toBeNull();
    // The target as the newest replaced record.
    expect(releaseNow(list(wire(5, "served", true, { rollback_to: ID(4) }), wire(4, "replaced"), wire(3, "replaced"))).takenOff).toBeNull();
  });

  it("falls back to the default host where the custom one isn't a plain DNS name", () => {
    const now = releaseNow(list(wire(4, "served", true)), [], app(ID(4), [{ host: "Bad Host!", kind: "custom" }, { host: "k3.apps.example", kind: "default" }]));
    expect(now.live).toMatchObject({ link: "https://k3.apps.example/", host: "k3.apps.example" });
  });

  it("names a release by its commit where the server gives no numbers, and shows nothing for a failed or missing read", () => {
    const now = releaseNow(list(wire(1, "served", true, { number: null })));
    expect(liveHeading(now.live!)).toBe("Commit bbbbbbb is live");
    expect(releaseNow({ kind: "failed" })).toEqual({ live: null, going: null, failed: null, takenOff: null, goBackTo: null });
    expect(releaseNow(null).live).toBeNull();
  });

  it("where the list isn't answered, works from the checked tasks' releases, but never claims a go-back took one off", () => {
    const task = shipTaskOf({ id: "tsk_a", title: "A" }, { ok: true, data: { merge: { state: "succeeded", sha: SHA("b"), observed_at: 1 }, release: { exists: true, release_id: ID(1), commit_sha: SHA("b"), state: "failed", observed_at: 9, failure_code: "release_too_large", served: false, result_url: null, waiting: null } } }) as ShipTask;
    const now = releaseNow(historyRead({ ok: false, status: 403, code: "not_allowed" }, [task]), [task]);
    expect(now.failed).toMatchObject({ number: null, failureCode: "release_too_large" });
    expect(now.takenOff).toBeNull();
  });
});

describe("while a newer release is on its way (the architect, 2026-11-30)", () => {
  // The host is switched to r5's script before r5's marker comes back, so the server says nothing is served.
  const switching = () => records(wire(5, "awaiting_confirmation"), wire(4, "served"), wire(3, "replaced"));

  it("keeps the release customers had live in History, with the new one on its way", () => {
    const list = switching();
    expect(stillLive(list)?.id).toBe(ID(4));
    const read = historyRead({ ok: true, data: { releases: [wire(5, "awaiting_confirmation"), wire(4, "served"), wire(3, "replaced")], next_cursor: null } });
    expect(read?.kind === "rows" && read.rows.map((row) => [row.release.number, row.kind])).toEqual([
      [4, "live"],
      [5, "going"],
      [3, "replaced"],
    ]);
  });

  it("keeps the banner on it, shows the release on its way, and offers no Go back meanwhile", () => {
    const list = switching();
    const now = releaseNow({ kind: "rows", rows: releaseHistory(list, ID(4)), more: false, numbered: true, records: list });
    expect(now.live?.release.id).toBe(ID(4));
    expect(now.going?.release.id).toBe(ID(5));
    expect(now.goBackTo).toBeNull();
  });

  it("shows nothing kept live where something is served, or nothing is on its way", () => {
    expect(stillLive(records(wire(5, "awaiting_confirmation"), wire(4, "served", true)))).toBeNull();
    expect(stillLive(records(wire(5, "failed"), wire(4, "served")))).toBeNull();
    expect(stillLive(records(wire(5, "awaiting_approval"), wire(4, "served")))).toBeNull();
    // Unpublishing (private room, suspension, takedown) leaves no record in state served, so nothing is kept live.
    expect(stillLive(records(wire(5, "queued"), wire(4, "unpublished")))).toBeNull();
  });

  it("known gap: a held app (no_releaser) or a content stop with a release on its way still shows the one before it live", () => {
    // The list reads exactly as a switch does: nothing served, r5 on its way, r4 recorded served. Until the marker step sets
    // r5 back, everyone sees r4 as live.
    expect(stillLive(records(wire(5, "queued"), wire(4, "served"), wire(3, "replaced")))?.id).toBe(ID(4));
  });

  it("for a member whose list leaves out the release in flight, shows nothing live rather than a wrong one", () => {
    // r5 is another person's task, so the member's list has r4 alone, no longer served by the flag.
    const list = records(wire(4, "served"), wire(3, "replaced"));
    expect(stillLive(list)).toBeNull();
    const now = releaseNow({ kind: "rows", rows: releaseHistory(list), more: false, numbered: false, records: list });
    expect(now.live).toBeNull();
    expect(now.going).toBeNull();
    expect(releaseHistory(list).map((row) => [row.release.number, row.kind])).toEqual([[3, "replaced"]]);
  });

  it("keeps the live release live while a go-back is on its way, going back to the release it names", () => {
    const list = records(wire(6, "awaiting_confirmation", false, { rollback_to: ID(3) }), wire(5, "served"), wire(3, "replaced"));
    expect(stillLive(list)?.id).toBe(ID(5));
    const now = releaseNow({ kind: "rows", rows: releaseHistory(list, ID(5)), more: false, numbered: true, records: list });
    expect(now.live?.release.id).toBe(ID(5));
    expect(now.going).toMatchObject({ release: { id: ID(6) }, backTo: { id: ID(3) } });
    expect(now.takenOff).toBeNull();
    expect(now.goBackTo).toBeNull();
  });
});
