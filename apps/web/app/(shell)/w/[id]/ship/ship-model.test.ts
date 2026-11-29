import { describe, expect, it } from "vitest";
import type { Preview, PreviewRelease } from "./preview-model";
import { approvedWork, holdsDeployGrant, liveNow, previewPlace, releasePlan, rollbackTargets, sectionOf, shipTaskOf, type PlanInput, type ShipTask } from "./ship-model";

// Ship's three steps (DEMO-TO-WEB.md slice 7; decision 266), worked out from the server's reads only.

const sha = (c: string) => c.repeat(40);
const BUILD = `bld_${"1a".repeat(16)}`;
const REL = (c: string) => `rel_${c.repeat(32)}`;

const status = (over: { state?: string; sha?: string | null; at?: number | null; release?: unknown } = {}) => ({
  ok: true as const,
  data: { task_id: "t", linked: true, pull_request: null, checks: null, merge: { state: over.state ?? "succeeded", reason: null, observed_at: over.at === undefined ? 100 : over.at, sha: over.sha === undefined ? sha("a") : over.sha, requested_by: null }, release: over.release ?? { exists: false }, preview: { exists: false } },
});
const released = (over: Record<string, unknown> = {}) => ({ exists: true, release_id: REL("9"), commit_sha: sha("a"), state: "served", observed_at: 1, failure_code: null, served: true, result_url: "https://app.example/", waiting: null, ...over });
const task = (id: string, c: string, at: number, release: unknown = { exists: false }): ShipTask => shipTaskOf({ id, title: `Task ${id}` }, status({ sha: sha(c), at, release })) as ShipTask;
const serving = (over: Partial<PreviewRelease> = {}): PreviewRelease => ({ id: REL("a"), task_id: "a", commit_sha: sha("a"), state: "served", build_id: BUILD, storage_warning: false, requested_by: "per_o", requested_at: 150, served_at: 160, failure_code: null, finished_at: 160, ...over });
const preview = (over: Partial<Preview> = {}): Preview => ({ state: "active", serving: serving(), replacement: null, default_host: "p.podster.site", custom_host: null, ...over });
const plan = (over: Partial<PlanInput>) => releasePlan({ read: { kind: "read", preview: preview() }, tasks: [], failedChecks: 0, isPublic: true, archived: false, ...over });

describe("a finished task's release status", () => {
  it("takes a merge commit only once the merge succeeded with one, and never reads an odd answer as not merged", () => {
    expect(shipTaskOf({ id: "a", title: "A" }, status())).toMatchObject({ mergeSha: sha("a"), mergedAt: 100, release: { kind: "none" } });
    expect(shipTaskOf({ id: "a", title: "A" }, status({ state: "requested", sha: null }))).toMatchObject({ mergeSha: null, mergedAt: null });
    expect(shipTaskOf({ id: "a", title: "A" }, status({ sha: "nothex" }))).toMatchObject({ mergeSha: null });
    expect(shipTaskOf({ id: "a", title: "A" }, { ok: false, status: 500, code: "x" })).toBeNull();
    expect(shipTaskOf({ id: "a", title: "A" }, { ok: true, data: { merge: null, release: { exists: false } } })).toBeNull();
    expect(shipTaskOf({ id: "a", title: "A" }, { ok: true, data: { merge: { state: "succeeded" }, release: { exists: true } } })).toBeNull();
  });

  it("lists approved work that isn't live, newest merge first, and live only by `served`", () => {
    const tasks = [task("a", "a", 100, released()), task("b", "b", 300), task("c", "c", 200, released({ commit_sha: sha("c"), state: "awaiting_confirmation", served: false, result_url: null }))];
    expect(approvedWork(tasks).map((t) => t.id)).toEqual(["b", "c"]);
    expect(liveNow(tasks)?.task.id).toBe("a");
  });
});

describe("whether the preview includes a task", () => {
  const said = (included: [string, string][], excluded: [string, string][] = []) => serving({ merges: { included: included.map(([task_id, c]) => ({ task_id, merge_sha: sha(c) })), excluded: excluded.map(([task_id, c]) => ({ task_id, merge_sha: sha(c) })) } });

  it("takes the server's word: included is in it, excluded isn't, and anything else is not known", () => {
    const s = said([["a", "a"], ["z", "e"]], [["b", "b"]]);
    expect(previewPlace(task("a", "a", 100), s, null)).toBe("in-preview");
    expect(previewPlace(task("z", "e", 90), s, null)).toBe("in-preview");
    expect(previewPlace(task("b", "b", 200), s, null)).toBe("not-in");
    // Recorded before the build was asked for, which the old rule would have counted as in it: the server didn't say.
    expect(previewPlace(task("y", "f", 10), s, 100)).toBe("not-known");
  });

  it("places a task only by its own merge commit, and its own commit is in it whatever the lists say", () => {
    const s = said([["z", "e"]], [["b", "b"]]);
    expect(previewPlace(task("z", "c", 90), s, null)).toBe("not-known");
    expect(previewPlace(task("b", "f", 200), s, null)).toBe("not-known");
    expect(previewPlace(task("a", "a", 100), s, null)).toBe("in-preview");
  });

  it("nothing is in no preview, and a task without a merge commit is not known", () => {
    expect(previewPlace(task("b", "b", 120), null, null)).toBe("not-in");
    expect(previewPlace({ ...task("t", "c", 90), mergeSha: null }, said([]), null)).toBe("not-known");
  });

  it("anything not known to be in it keeps Update preview offered rather than Release to customers", () => {
    const read = (s: PreviewRelease) => ({ kind: "read" as const, preview: preview({ serving: s }) });
    expect(plan({ read: read(said([["a", "a"]])), tasks: [task("a", "a", 100), task("late", "c", 140)] })).toMatchObject({ kind: "update-preview", task: { id: "late" } });
    // A newer merge the server says the preview holds doesn't need an update.
    expect(plan({ read: read(said([["a", "a"], ["late", "c"]])), tasks: [task("a", "a", 100), task("late", "c", 140)] })).toMatchObject({ kind: "from-preview", included: 2 });
    expect(plan({ read: read(said([["a", "a"], ["z", "e"]])), tasks: [task("a", "a", 100), task("z", "e", 90)] })).toMatchObject({ kind: "from-preview", included: 2 });
  });
});

describe("whether the preview includes a task, from a server before `merges` (the old strict rule)", () => {
  // The preview's build was asked for at 150 (`requested_at`), and its own task's merge was recorded at 100.
  it("its own commit is in it, and a merge recorded strictly before both the build and the preview's merge is in it", () => {
    expect(previewPlace(task("a", "a", 100), serving(), 100)).toBe("in-preview");
    expect(previewPlace(task("z", "e", 90), serving(), 100)).toBe("in-preview");
    expect(previewPlace(task("b", "b", 120), serving(), 100)).toBe("not-known");
  });

  it("a late-recorded merge is never in it: recorded after the preview's merge, though before its build was asked for", () => {
    expect(previewPlace(task("late", "c", 140), serving(), 100)).toBe("not-known");
    expect(previewPlace(task("after", "d", 160), serving(), 200)).toBe("not-known");
  });

  it("equal times count as not known, and so does a missing time", () => {
    expect(previewPlace(task("same", "c", 100), serving(), 100)).toBe("not-known");
    expect(previewPlace(task("same", "c", 150), serving(), 300)).toBe("not-known");
    expect(previewPlace(task("z", "e", 90), serving(), null)).toBe("not-known");
    expect(previewPlace({ ...task("t", "c", 90), mergedAt: null }, serving(), 100)).toBe("not-known");
  });

  it("a late-recorded newest merge keeps Update preview offered rather than Release to customers", () => {
    expect(plan({ tasks: [task("a", "a", 100), task("late", "c", 140)] })).toMatchObject({ kind: "update-preview", task: { id: "late" } });
  });
});

describe("step 3, decision 266", () => {
  it("offers Release to customers from a current preview, naming its build", () => {
    const result = plan({ tasks: [task("a", "a", 100), task("z", "e", 90)] });
    expect(result).toMatchObject({ kind: "from-preview", serving: { id: REL("a"), build_id: BUILD }, included: 2 });
  });

  it("replaces it with Update preview while merged work is newer than the preview, live or not", () => {
    expect(plan({ tasks: [task("a", "a", 100), task("b", "b", 200)] })).toMatchObject({ kind: "update-preview", task: { id: "b" } });
    expect(plan({ tasks: [task("a", "a", 100), task("b", "b", 200, released({ commit_sha: sha("b") }))] })).toMatchObject({ kind: "update-preview", task: { id: "b" } });
  });

  it("offers no direct release while previews are on, only one from a preview, whatever the API allows", () => {
    for (const p of [null, preview({ serving: null, replacement: serving({ state: "uploading", build_id: null }) }), preview({ replacement: serving({ id: REL("b"), state: "queued" }) }), preview({ state: "deleting" })]) {
      const result = plan({ read: { kind: "read", preview: p }, tasks: [task("a", "a", 100)] });
      expect(["make-preview", "wait-preview"]).toContain(result.kind);
    }
  });

  it("offers a direct release only while previews are off, of the newest merged task", () => {
    expect(plan({ read: { kind: "off" }, tasks: [task("a", "a", 100), task("b", "b", 200)] })).toMatchObject({ kind: "direct", task: { id: "b", mergeSha: sha("b") } });
    expect(plan({ read: { kind: "off" }, tasks: [] })).toEqual({ kind: "nothing-new" });
  });

  it("shows a release already asked for as waiting, never a second ask, and a served build as nothing new", () => {
    expect(plan({ tasks: [task("a", "a", 100, released({ state: "awaiting_approval", served: false, result_url: null }))] })).toMatchObject({ kind: "waiting", build: BUILD });
    expect(plan({ tasks: [task("a", "a", 100, released({ state: "uploading", served: false, result_url: null }))] })).toMatchObject({ kind: "going-live" });
    expect(plan({ tasks: [task("a", "a", 100, released())] })).toEqual({ kind: "nothing-new" });
  });

  it("offers nothing it can't stand behind: a failed check, an unread preview task, no build, a failed or hidden preview read", () => {
    expect(plan({ tasks: [task("a", "a", 100)], failedChecks: 1 }).kind).toBe("unchecked");
    expect(plan({ tasks: [task("z", "e", 90)] }).kind).toBe("unchecked");
    expect(plan({ read: { kind: "read", preview: preview({ serving: serving({ build_id: null }) }) }, tasks: [task("a", "a", 100)] }).kind).toBe("unchecked");
    expect(plan({ read: { kind: "failed" } }).kind).toBe("unknown");
    expect(plan({ read: { kind: "hidden" } }).kind).toBe("unknown");
  });

  it("a private room releases nothing (decision 251), nor an archived one, nor a deployment without release", () => {
    expect(plan({ isPublic: false, tasks: [task("a", "a", 100)] })).toEqual({ kind: "private" });
    // Visibility only managers can read: unknown offers what the viewer is otherwise entitled to, and the server decides.
    expect(plan({ isPublic: null, tasks: [task("a", "a", 100)] })).toMatchObject({ kind: "from-preview" });
    expect(plan({ isPublic: null, read: { kind: "off" }, tasks: [task("a", "a", 100)] })).toMatchObject({ kind: "direct" });
    expect(plan({ archived: true, tasks: [task("a", "a", 100)] })).toEqual({ kind: "archived" });
    expect(plan({ read: { kind: "unavailable" } })).toEqual({ kind: "unavailable" });
  });
});

describe("who may ask", () => {
  it("is someone the grants read lists with their own live deployment grant, and nobody else", () => {
    const grant = (over: Record<string, unknown> = {}) => ({ id: "g", principal_id: "per_me", action: "deploy", delegated_by: "per_o", created_at: 1, expires_at: null, revoked_at: null, state: "live", ...over });
    const read = (grants: unknown[]) => ({ ok: true as const, data: { grants } as never });
    expect(holdsDeployGrant(read([grant()]), "per_me")).toBe(true);
    for (const grants of [[grant({ state: "stale" })], [grant({ action: "merge" })], [grant({ principal_id: "per_other" })], []]) expect(holdsDeployGrant(read(grants), "per_me")).toBe(false);
    expect(holdsDeployGrant({ ok: false, status: 404, code: "not_found" }, "per_me")).toBe(false);
    expect(holdsDeployGrant(read([grant()]), null)).toBe(false);
    expect(holdsDeployGrant(null, "per_me")).toBe(false);
  });
});

describe("going back", () => {
  it("offers only a release that was served once and has since left", () => {
    const tasks = [task("a", "a", 100, released({ state: "replaced", served: false })), task("b", "b", 200, released({ commit_sha: sha("b") })), task("c", "c", 300, released({ commit_sha: sha("c"), state: "failed", served: false })), task("d", "d", 50, released({ commit_sha: sha("d"), state: "unpublished", served: false }))];
    expect(rollbackTargets(tasks).map((t) => t.task.id)).toEqual(["a", "d"]);
  });
});

describe("the section in the URL", () => {
  it("is Releases unless it names another", () => {
    expect([sectionOf(undefined), sectionOf("settings"), sectionOf("infrastructure"), sectionOf("x"), sectionOf(["settings"])]).toEqual(["releases", "settings", "infrastructure", "releases", "releases"]);
  });
});
