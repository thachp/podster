import { describe, expect, it } from "vitest";
import type { Preview, PreviewRelease } from "./preview-model";
import { approvedWork, confirmingMerges, holdsDeployGrant, inLive, liveNow, previewPlace, releasePlan, sectionOf, shipTaskOf, type PlanInput, type ShipTask } from "./ship-model";
import { appEnvRead, envPending } from "./env-model";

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

describe("approved work whose merge isn't confirmed yet (issue 951)", () => {
  it("lists a merge Podster asked for or is reading again, never a confirmed, failed or unasked one", () => {
    const of = (id: string, state: string, c: string | null = null) => shipTaskOf({ id, title: id }, status({ state, sha: c === null ? null : sha(c) })) as ShipTask;
    const tasks = [of("asked", "requested"), of("unknown", "outcome_unknown"), of("done", "succeeded", "d"), of("failed", "failed"), of("none", "not_requested")];
    expect(confirmingMerges(tasks).map((t) => t.id)).toEqual(["asked", "unknown"]);
    // None of it is offered as approved work to release until it's confirmed.
    expect(approvedWork(tasks).map((t) => t.id)).toEqual(["done"]);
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

  it("replaces it with Update preview while merged work is newer than the preview and not yet live", () => {
    expect(plan({ tasks: [task("a", "a", 100), task("b", "b", 200)] })).toMatchObject({ kind: "update-preview", task: { id: "b" } });
    // Asked for but not served yet: still not what customers have.
    expect(plan({ tasks: [task("a", "a", 100), task("b", "b", 200, released({ commit_sha: sha("b"), state: "failed", served: false, result_url: null }))] })).toMatchObject({ kind: "update-preview", task: { id: "b" } });
  });

  it("shows the newest merge's release already asked for or going live as it is, with the preview behind it, beside an older preview", () => {
    const pendingB = (state: string) => [task("a", "a", 100), task("b", "b", 200, released({ release_id: REL("b"), commit_sha: sha("b"), state, served: false, result_url: null }))];
    expect(plan({ tasks: pendingB("awaiting_approval") })).toMatchObject({ kind: "waiting", task: { id: "b" }, release: { release_id: REL("b") }, build: null, behind: { id: "b" } });
    expect(plan({ tasks: pendingB("uploading") })).toMatchObject({ kind: "going-live", task: { id: "b" }, release: { release_id: REL("b") }, behind: { id: "b" } });
    // Its release hidden from this viewer: no release offered, said as hidden, and the preview still behind.
    const hiddenB = shipTaskOf({ id: "b", title: "Task b" }, { ok: true, data: { merge: status({ sha: sha("b"), at: 200 }).data.merge, release: null } }) as ShipTask;
    expect(plan({ tasks: [task("a", "a", 100), hiddenB] })).toMatchObject({ kind: "unchecked", hidden: true, behind: { id: "b" } });
    // A failed check still comes first.
    expect(plan({ tasks: pendingB("awaiting_approval"), failedChecks: 1 })).toEqual({ kind: "unchecked" });
    // No release pending for it: Update preview, as before.
    expect(plan({ tasks: [task("a", "a", 100), task("b", "b", 200)] })).toMatchObject({ kind: "update-preview", task: { id: "b" } });
  });

  it("says a release status hidden from this viewer as hidden on a current preview too, with nothing behind", () => {
    const hiddenA = shipTaskOf({ id: "a", title: "Task a" }, { ok: true, data: { merge: status({ sha: sha("a"), at: 100 }).data.merge, release: null } }) as ShipTask;
    expect(plan({ tasks: [hiddenA] })).toEqual({ kind: "unchecked", hidden: true });
  });

  it("says nothing new when customers already have the newest merged work, whatever the preview shows", () => {
    const liveB = task("b", "b", 200, released({ commit_sha: sha("b") }));
    // An older preview: updating it wouldn't give customers anything new.
    expect(plan({ tasks: [task("a", "a", 100), liveB] })).toEqual({ kind: "nothing-new" });
    // No preview at all: nothing to make one of.
    expect(plan({ read: { kind: "read", preview: null }, tasks: [task("a", "a", 100), liveB] })).toEqual({ kind: "nothing-new" });
    expect(plan({ read: { kind: "read", preview: preview({ serving: null }) }, tasks: [liveB] })).toEqual({ kind: "nothing-new" });
    // Checked before the preview's building state, as the demo does.
    expect(plan({ read: { kind: "read", preview: preview({ state: "deleting" }) }, tasks: [task("a", "a", 100), liveB] })).toEqual({ kind: "nothing-new" });
    // A not-live newest task with no preview still asks for one first.
    expect(plan({ read: { kind: "read", preview: null }, tasks: [task("a", "a", 100, released()), task("b", "b", 200)] })).toEqual({ kind: "make-preview" });
  });

  it("offers no direct release while previews are on, only one from a preview, whatever the API allows", () => {
    for (const p of [null, preview({ serving: null, replacement: serving({ state: "uploading", build_id: null }) }), preview({ replacement: serving({ id: REL("b"), state: "queued" }) }), preview({ state: "deleting" })]) {
      const result = plan({ read: { kind: "read", preview: p }, tasks: [task("a", "a", 100)] });
      expect(["make-preview", "wait-preview"]).toContain(result.kind);
    }
  });

  it("judges nothing new as step 1 does: by the live commit or what the live release carries, not only a served task", () => {
    const tasks = [task("a", "a", 100), task("b", "b", 200)];
    const byCommit = { commitSha: sha("b"), serving: null, carried: ["a"] };
    const byCarried = { commitSha: "f".repeat(40), serving: null, carried: ["a", "b"] };
    for (const live of [byCommit, byCarried]) {
      expect(plan({ read: { kind: "read", preview: null }, tasks, live })).toEqual({ kind: "nothing-new" });
      expect(plan({ tasks, live })).toEqual({ kind: "nothing-new" });
      expect(plan({ read: { kind: "off" }, tasks, live })).toEqual({ kind: "nothing-new" });
    }
    // Work the live release doesn't carry is still new.
    expect(plan({ read: { kind: "read", preview: null }, tasks, live: { commitSha: sha("a"), serving: null } })).toEqual({ kind: "make-preview" });
  });

  it("shows a pending re-release of the live commit as waiting or going live, never nothing new or a second ask", () => {
    const live = { commitSha: sha("b"), serving: null };
    const changes = { added: ["SHOP_TZ"], changed: [], removed: [] };
    const env = appEnvRead({ ok: true, data: { version: 3, variables: [], live: { env_version: 1, static: false, changes } } });
    const again = (state: string) => [task("a", "a", 100), task("b", "b", 200, released({ commit_sha: sha("b"), state, served: false, result_url: null }))];
    for (const read of [{ kind: "off" as const }, { kind: "read" as const, preview: null }]) {
      for (const e of [null, env]) {
        expect(plan({ read, tasks: again("awaiting_approval"), live, env: e })).toMatchObject({ kind: "waiting", task: { id: "b" } });
        expect(plan({ read, tasks: again("uploading"), live, env: e })).toMatchObject({ kind: "going-live", task: { id: "b" } });
      }
    }
  });

  it("doesn't trust a served newest merge over a merge with no recorded time that's still to release", () => {
    const untimed = { ...task("c", "c", 300), mergedAt: null };
    const tasks = [task("a", "a", 100), task("b", "b", 200, released({ commit_sha: sha("b") })), untimed];
    expect(plan({ read: { kind: "read", preview: null }, tasks }).kind).not.toBe("nothing-new");
    expect(plan({ read: { kind: "off" }, tasks }).kind).not.toBe("nothing-new");
  });

  it("never says nothing new where a check failed or the preview's own task is unread: a newer merge could be missing", () => {
    const liveB = [task("a", "a", 100), task("b", "b", 200, released({ commit_sha: sha("b") }))];
    expect(plan({ read: { kind: "read", preview: null }, tasks: liveB, failedChecks: 1 })).toEqual({ kind: "unchecked" });
    expect(plan({ tasks: liveB, failedChecks: 1 })).toEqual({ kind: "unchecked" });
    expect(plan({ read: { kind: "off" }, tasks: liveB, failedChecks: 1 })).toEqual({ kind: "unchecked" });
    expect(plan({ read: { kind: "off" }, tasks: [task("a", "a", 100, released())], failedChecks: 1 })).toEqual({ kind: "unchecked" });
    expect(plan({ tasks: [task("a", "a", 100, released())], failedChecks: 1 })).toEqual({ kind: "unchecked" });
    expect(plan({ read: { kind: "off" }, tasks: [task("a", "a", 100), task("b", "b", 200)], live: { commitSha: sha("b"), serving: null, carried: ["a"] }, failedChecks: 1 })).toEqual({ kind: "unchecked" });
    // The preview serves a task Ship didn't read.
    expect(plan({ read: { kind: "read", preview: preview({ serving: serving({ task_id: "x", commit_sha: sha("x") }) }) }, tasks: liveB })).toEqual({ kind: "unchecked" });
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

describe("the section in the URL", () => {
  it("is Releases unless it names another", () => {
    expect([sectionOf(undefined), sectionOf("settings"), sectionOf("infrastructure"), sectionOf("x"), sectionOf(["settings"])]).toEqual(["releases", "settings", "infrastructure", "releases", "releases"]);
  });
});

describe("a release that carries only variable changes (decision 277)", () => {
  // The preview serves the live commit: task a's, whose release is served. The room's variables are at version 3.
  const env = (live: unknown, version = 3) => appEnvRead({ ok: true, data: { version, variables: [], live } });
  const liveTasks = [task("a", "a", 100, released())];
  const changes = { added: ["SHOP_TZ"], changed: ["SUPPORT"], removed: ["OLD"] };

  it("offers Release to customers for the live commit's preview when the variables are newer than the live release's", () => {
    expect(plan({ tasks: liveTasks, env: env({ env_version: 1, static: false, changes }) })).toMatchObject({ kind: "from-preview", serving: { build_id: BUILD }, envOnly: true, env: changes, included: 0 });
    // Previews off: the same commit again, directly.
    expect(plan({ read: { kind: "off" }, tasks: liveTasks, env: env({ env_version: 1, static: false, changes }) })).toMatchObject({ kind: "direct", task: { id: "a" }, envOnly: true, env: changes });
    // Previews on, but no preview, or an older one than what customers have: the variables alone, of the live commit.
    const liveB = [task("a", "a", 100), task("b", "b", 200, released({ commit_sha: sha("b") }))];
    expect(plan({ read: { kind: "read", preview: null }, tasks: liveB, env: env({ env_version: 1, static: false, changes }) })).toEqual({ kind: "direct", task: liveB[1], envOnly: true, env: changes, previewsOn: true });
    expect(plan({ tasks: liveB, env: env({ env_version: 1, static: false, changes }) })).toMatchObject({ kind: "direct", task: { id: "b" }, envOnly: true, previewsOn: true });
    expect(plan({ tasks: liveB, env: env({ env_version: 1, static: true, changes: { added: [], changed: [], removed: [] } }) })).toEqual({ kind: "nothing-new", staticEnv: true });
    // A record the server couldn't compare still offers it, saying it can't list them.
    expect(plan({ tasks: liveTasks, env: env({ env_version: 1, static: false, changes: null }) })).toMatchObject({ kind: "from-preview", envOnly: true, env: "unlisted" });
  });

  it("offers nothing new when neither the commit nor the variables changed", () => {
    expect(plan({ tasks: liveTasks, env: env({ env_version: 3, static: false, changes: { added: [], changed: [], removed: [] } }) })).toEqual({ kind: "nothing-new" });
    // A version that moved and came back to what's live, an older server, an unread or hidden read: nothing new.
    expect(plan({ tasks: liveTasks, env: env({ env_version: 1, static: false, changes: { added: [], changed: [], removed: [] } }) })).toEqual({ kind: "nothing-new" });
    expect(plan({ tasks: liveTasks, env: appEnvRead({ ok: true, data: { version: 3, variables: [] } }) })).toEqual({ kind: "nothing-new" });
    expect(plan({ tasks: liveTasks, env: { kind: "failed" } })).toEqual({ kind: "nothing-new" });
    expect(plan({ tasks: liveTasks, env: { kind: "hidden" } })).toEqual({ kind: "nothing-new" });
  });

  it("offers nothing where the live release isn't known to carry code (`static: null`): Ship doesn't guess", () => {
    expect(plan({ tasks: liveTasks, env: env({ env_version: 1, static: null, changes }) })).toEqual({ kind: "nothing-new" });
    expect(plan({ read: { kind: "off" }, tasks: liveTasks, env: env({ env_version: 1, static: null, changes }) })).toEqual({ kind: "nothing-new" });
    expect(envPending(env({ env_version: 1, static: null, changes }))).toBeNull();
  });

  it("says a static live site gets no variables, so there's still nothing to release", () => {
    expect(plan({ tasks: liveTasks, env: env({ env_version: 1, static: true, changes: { added: [], changed: [], removed: [] } }) })).toEqual({ kind: "nothing-new", staticEnv: true });
  });

  it("names the variable changes beside new code too, and keeps every other rule as it was", () => {
    expect(plan({ tasks: [task("a", "a", 100)], env: env({ env_version: 1, static: false, changes }) })).toMatchObject({ kind: "from-preview", envOnly: false, env: changes });
    // Newer merged work still asks for Update preview first (decision 266), and a waiting release is never asked twice.
    expect(plan({ tasks: [...liveTasks, task("b", "b", 200)], env: env({ env_version: 1, static: false, changes }) })).toMatchObject({ kind: "update-preview" });
    expect(plan({ tasks: [task("a", "a", 100, released({ state: "awaiting_approval", served: false, result_url: null }))], env: env({ env_version: 1, static: false, changes }) })).toMatchObject({ kind: "waiting" });
    expect(plan({ isPublic: false, tasks: liveTasks, env: env({ env_version: 1, static: false, changes }) })).toEqual({ kind: "private" });
  });

  it("reads `live` for shape: odd is a failed read, absent is none", () => {
    expect(env({ env_version: "1", static: false, changes })).toEqual({ kind: "failed" });
    expect(env({ env_version: 1, static: false, changes: { added: ["lower"], changed: [], removed: [] } })).toEqual({ kind: "failed" });
    expect(envPending(appEnvRead({ ok: true, data: { version: 3, variables: [] } }))).toBeNull();
  });
});

describe("step 1: work already in what customers have isn't listed as not live", () => {
  // r4 at commit d is live, from task d. Tasks a, b and c merged before it was recorded; a's and b's own releases were replaced.
  const replaced = (c: string) => released({ commit_sha: sha(c), state: "replaced", served: false, result_url: null });
  const tasks = [task("d", "d", 400, released({ commit_sha: sha("d") })), task("a", "a", 100, replaced("a")), task("b", "b", 200, replaced("b")), task("c", "c", 300)];
  const compared = (included: string[], excluded: string[] = []) =>
    serving({ commit_sha: sha("d"), task_id: "d", merges: { included: included.map((c) => ({ task_id: c, merge_sha: sha(c) })), excluded: excluded.map((c) => ({ task_id: c, merge_sha: sha(c) })) } });

  it("leaves out the live commit and the merges the server's compare of the live commit's preview includes", () => {
    const live = { commitSha: sha("d"), serving: compared(["a", "b", "c"]) };
    expect(approvedWork(tasks, live).map((t) => t.id)).toEqual([]);
    expect(approvedWork([...tasks, task("e", "e", 500)], live).map((t) => t.id)).toEqual(["e"]);
    // Without knowing what's live, the old rule: only a task's own served release.
    expect(approvedWork(tasks).map((t) => t.id)).toEqual(["c", "b", "a"]);
  });

  it("keeps showing a merge in neither compare list, or with no compare at all, whatever order merges were recorded in", () => {
    expect(inLive(task("c", "c", 300), { commitSha: sha("d"), serving: compared(["a"]) })).toBe(false);
    expect(inLive(task("c", "c", 300), { commitSha: sha("d"), serving: null })).toBe(false);
    expect(inLive(task("c", "c", 300), { commitSha: sha("d"), serving: serving({ commit_sha: sha("d"), task_id: "d" }) })).toBe(false);
    expect(approvedWork(tasks, { commitSha: sha("d"), serving: null }).map((t) => t.id)).toEqual(["c", "b", "a"]);
  });

  it("keeps showing work merged before the live commit but not in it, as after a revert the compare excludes", () => {
    const live = { commitSha: sha("d"), serving: compared(["a"], ["b"]) };
    expect(inLive(task("b", "b", 200, replaced("b")), live)).toBe(false);
    expect(approvedWork(tasks, live).map((t) => t.id)).toEqual(["c", "b"]);
  });

  it("takes a compare only of the live commit's preview, and never counts an unmerged task", () => {
    expect(inLive(task("e", "e", 500), { commitSha: sha("d"), serving: serving({ commit_sha: sha("f"), merges: compared(["e"]).merges }) })).toBe(false);
    expect(inLive({ ...task("x", "c", 10), mergeSha: null }, { commitSha: sha("d"), serving: compared(["c"]) })).toBe(false);
    expect(inLive(task("d", "d", 400), { commitSha: sha("d"), serving: null })).toBe(true);
  });

  it("leaves out work the server says the live release carries, as a promotion to a separate Release branch does (issue 951's staging check)", () => {
    // r2 is a promotion's merge commit p, which no task names and no preview serves; a, b and c were merged before it was
    // promoted, and e after. Only the room's record knows which the promotion carried.
    const live = { commitSha: sha("p"), serving: serving({ commit_sha: sha("e"), task_id: "e" }), carried: ["c", "b", "a"] };
    expect(approvedWork([...tasks.slice(1), task("e", "e", 500)], live).map((t) => t.id)).toEqual(["e"]);
    // Without it, every one of them is shown, never hidden on a guess.
    expect(approvedWork([...tasks.slice(1), task("e", "e", 500)], { ...live, carried: undefined }).map((t) => t.id)).toEqual(["e", "c", "b", "a"]);
    expect(inLive({ ...task("x", "c", 10), mergeSha: null }, live)).toBe(false);
  });
});
