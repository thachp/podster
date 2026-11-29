import { describe, expect, it } from "vitest";
import { canGoBack, historyTime, releaseHistory } from "./release-history";
import { shipTaskOf, type ShipTask } from "./ship-model";

const SHA = (c: string) => c.repeat(40);
const task = (id: string, release: unknown): ShipTask =>
  shipTaskOf({ id, title: id }, { ok: true, data: { merge: { state: "succeeded", reason: null, observed_at: 1, sha: SHA("a"), requested_by: null }, release } }) as ShipTask;
const rel = (state: string, served: boolean, observed_at: number) => ({ exists: true, release_id: `rel_${state}`, commit_sha: SHA("b"), state, observed_at, failure_code: null, served, result_url: null, waiting: null });

describe("releaseHistory", () => {
  it("keeps what went live, left, failed or was declined, live first then newest; nothing waiting or under way, and nothing unread", () => {
    const rows = releaseHistory([
      task("old", rel("replaced", false, 10)),
      task("waiting", rel("awaiting_approval", false, 50)),
      task("going", rel("uploading", false, 60)),
      task("confirming", rel("awaiting_confirmation", false, 70)),
      task("failed", rel("failed", false, 40)),
      task("live", rel("served", true, 20)),
      task("off", rel("unpublished", false, 30)),
      task("declined", rel("declined", false, 5)),
      task("none", { exists: false }),
      task("hidden", null),
    ]);
    expect(rows.map((row) => [row.task.id, row.kind])).toEqual([
      ["live", "live"],
      ["failed", "failed"],
      ["off", "unpublished"],
      ["old", "replaced"],
      ["declined", "declined"],
    ]);
    expect(rows.filter(canGoBack).map((row) => row.task.id)).toEqual(["off", "old"]);
  });

  it("says Live only by served, whatever the state is called", () => {
    expect(releaseHistory([task("x", rel("replaced", true, 1))])[0].kind).toBe("live");
  });

  it("formats the server's time in UTC", () => {
    expect(historyTime(Date.UTC(2026, 0, 3, 9, 5))).toBe("Jan 3, 9:05 AM UTC");
  });
});
