import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";

// The storage for linking an existing GitHub repository (docs/spec/EXISTING-REPO.md, section 9; issue 741, slice E3):
// the room's step 72 and D1's `0011_upstream_repo_routing.sql`. Slice E5's link job writes `repo_link_source`, and the rest wait on E6 to E8, so
// this holds only that the step reaches a room made before it and a fresh one, runs again safely, leaves every existing
// link `managed`, and keeps the checks its rows need; and that D1's routing rows gain the two upstream IDs, null for
// every row written before them.

const BINDINGS = env as any;
let key: any;
const ORG = "org_er_room";
const OWNER = { id: "per_ErOwner", org: ORG };

async function assertion() {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: ORG, orgs: [ORG], admin_orgs: [ORG], org_since: { [ORG]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(OWNER.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function get(path: string) {
  const res = await SELF.fetch(`https://api.internal${path}`, { headers: { "x-podster-assertion": await assertion() } });
  return res.status;
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const schemaVersion = (id: string) => inRoom(id, (sql) => sql.exec("SELECT version FROM schema_version").one().version as number);
const refuses = (fn: () => unknown) => { try { fn(); return false; } catch { return true; } };

const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

async function room() {
  const made = await SELF.fetch("https://api.internal/v1/workspaces", {
    method: "POST",
    headers: { "x-podster-assertion": await assertion(), "content-type": "application/json", "idempotency-key": `er-key-${++counter}` },
    body: JSON.stringify({ name: "Existing repository schema" }),
  });
  const id: string = ((await made.json()) as any).id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  return id;
}

const TASK = "tsk_er_1";
const OTHER_TASK = "tsk_er_2";
const SHA = "a".repeat(40);
const TABLES = ["repo_link_source", "upstream_pr", "task_base"];

/** A managed link and two tasks, as a room before this step holds them. */
function seed(sql: any) {
  sql.exec(
    `INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at)
       VALUES ('rl_er_1', 'rr_er_1', 'github', 987720001, 4242, 'podsterdev/schema', 'public', 'main', 'ready', ?, 1, 1, 1)`,
    OWNER.id);
  for (const task of [TASK, OTHER_TASK]) {
    sql.exec(
      "INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES (?, 'Task', 'x', ?, ?, 'open', 1, 1, 1)",
      task, OWNER.id, OWNER.id);
  }
}

/** A link's source as a read will work it out: no row is `managed`. */
const sourceOf = (sql: any) =>
  sql.exec("SELECT coalesce((SELECT s.source FROM repo_link_source s WHERE s.link_id = l.id), 'managed') AS source FROM repo_link l").toArray();

const upstreamLink = (sql: any, extra: Record<string, unknown> = {}) => {
  const row: Record<string, unknown> = {
    link_id: "rl_er_1", source: "upstream", upstream_repo_id: 5550001, upstream_owner_id: 6660001, upstream_installation_id: 7770001,
    upstream_default_branch: "main", upstream_visibility: "private", ...extra,
  };
  const columns = Object.keys(row);
  sql.exec(`INSERT INTO repo_link_source (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, ...Object.values(row));
};

describe("room schema step 72 (EXISTING-REPO.md, section 9)", () => {
  it("is in a fresh room, empty, and every link there reads as managed", async () => {
    const id = await room();
    const found = await inRoom(id, (sql) => {
      seed(sql);
      return {
        rows: TABLES.map((t) => sql.exec(`SELECT count(*) AS n FROM ${t}`).one().n),
        source: sourceOf(sql),
      };
    });
    expect(found).toEqual({ rows: [0, 0, 0], source: [{ source: "managed" }] });
  });

  it("reaches a room made before it, keeps its link managed, writes no row, and runs again safely over rows it holds", async () => {
    const id = await room();
    const latest = await schemaVersion(id);
    const before = await inRoom(id, (sql) => {
      seed(sql);
      for (const table of TABLES) sql.exec(`DROP TABLE ${table}`);
      // Thirteen steps back, this one and the twelve after it: steps 73 (the request's source, slice E5), 74 (task keys), 75
      // (room tags), 76 (decisions), 77 (notifications), 78 (a copy's retirement, slice E8), 79 (an archived decision), 80 (an
      // archived task), 81 (the Decisions switch), 82 (an opening's catalog ID), 83 (no-code tasks) and 84 (the Release
      // branch's moves) come after this one, and run again safely too.
      sql.exec("UPDATE schema_version SET version = version - 13");
      return sql.exec("SELECT * FROM repo_link").toArray();
    });
    expect(await get(`/v1/workspaces/${id}`)).toBe(200);
    expect(await schemaVersion(id)).toBe(latest);
    // Every table is there and empty, the link is as it was, and it reads as managed.
    expect(await inRoom(id, (sql) => ({
      rows: TABLES.map((t) => sql.exec(`SELECT count(*) AS n FROM ${t}`).one().n),
      link: sql.exec("SELECT * FROM repo_link").toArray(),
      source: sourceOf(sql),
    }))).toEqual({ rows: [0, 0, 0], link: before, source: [{ source: "managed" }] });
    // A row in each, then the step again: every row is kept whole.
    const rows = await inRoom(id, (sql) => {
      upstreamLink(sql, { last_synced_sha: SHA, synced_at: 5 });
      sql.exec("INSERT INTO upstream_pr (task_id, submission_no, pr_number, commit_sha, state, opened_at, observed_at) VALUES (?, 1, 42, ?, 'open', 6, 6)", TASK, SHA);
      sql.exec("INSERT INTO task_base (task_id, base_sha, recorded_at) VALUES (?, ?, 4)", TASK, SHA);
      return TABLES.map((t) => sql.exec(`SELECT * FROM ${t}`).toArray());
    });
    await inRoom(id, (sql) => sql.exec("UPDATE schema_version SET version = version - 13"));
    expect(await get(`/v1/workspaces/${id}`)).toBe(200);
    expect(await schemaVersion(id)).toBe(latest);
    expect(await inRoom(id, (sql) => TABLES.map((t) => sql.exec(`SELECT * FROM ${t}`).toArray()))).toEqual(rows);
    expect(await inRoom(id, sourceOf)).toEqual([{ source: "upstream" }]);
  });

  it("keeps a link's source to its two names, the upstream's facts to an upstream link, and a sync's head with its time", async () => {
    const id = await room();
    const result = await inRoom(id, (sql) => {
      seed(sql);
      const tries = {
        otherSource: refuses(() => upstreamLink(sql, { source: "fork" })),
        managedWithUpstream: refuses(() => sql.exec("INSERT INTO repo_link_source (link_id, source, upstream_repo_id) VALUES ('rl_er_1', 'managed', 1)")),
        managedWithSync: refuses(() => sql.exec("INSERT INTO repo_link_source (link_id, source, last_synced_sha, synced_at) VALUES ('rl_er_1', 'managed', ?, 1)", SHA)),
        upstreamMissingInstallation: refuses(() => upstreamLink(sql, { upstream_installation_id: null })),
        upstreamMissingBranch: refuses(() => upstreamLink(sql, { upstream_default_branch: null })),
        internalVisibility: refuses(() => upstreamLink(sql, { upstream_visibility: "internal" })),
        textRepoId: refuses(() => upstreamLink(sql, { upstream_repo_id: "five" })),
        realRepoId: refuses(() => upstreamLink(sql, { upstream_repo_id: 5550001.5 })),
        zeroOwner: refuses(() => upstreamLink(sql, { upstream_owner_id: 0 })),
        emptyBranch: refuses(() => upstreamLink(sql, { upstream_default_branch: "" })),
        shaWithoutTime: refuses(() => upstreamLink(sql, { last_synced_sha: SHA })),
        timeWithoutSha: refuses(() => upstreamLink(sql, { synced_at: 1 })),
        shortSha: refuses(() => upstreamLink(sql, { last_synced_sha: "abc", synced_at: 1 })),
        upperSha: refuses(() => upstreamLink(sql, { last_synced_sha: "A".repeat(40), synced_at: 1 })),
        unknownLink: refuses(() => upstreamLink(sql, { link_id: "rl_er_missing" })),
      };
      // Nothing refused left a row behind, so no refusal above was only a second row's.
      const leftover = sql.exec("SELECT count(*) AS n FROM repo_link_source").one().n;
      const managed = !refuses(() => sql.exec("INSERT INTO repo_link_source (link_id, source) VALUES ('rl_er_1', 'managed')"));
      sql.exec("DELETE FROM repo_link_source");
      const upstream = !refuses(() => upstreamLink(sql));
      const synced = !refuses(() => sql.exec("UPDATE repo_link_source SET last_synced_sha = ?, synced_at = 9", "c".repeat(64)));
      const twice = refuses(() => upstreamLink(sql));
      return { tries, leftover, managed, upstream, synced, twice };
    });
    expect(result).toEqual({
      tries: Object.fromEntries(Object.keys(result.tries).map((k) => [k, true])),
      leftover: 0, managed: true, upstream: true, synced: true, twice: true,
    });
  });

  it("keeps one upstream pull request a task, at a commit, in one of three states, seen no earlier than it was opened", async () => {
    const id = await room();
    const result = await inRoom(id, (sql) => {
      seed(sql);
      const pr = (extra: Record<string, unknown> = {}) => {
        const row: Record<string, unknown> = {
          task_id: TASK, submission_no: 1, pr_number: 42, commit_sha: SHA, state: "open", opened_at: 1, observed_at: 1, ...extra,
        };
        const columns = Object.keys(row);
        sql.exec(`INSERT INTO upstream_pr (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, ...Object.values(row));
      };
      const tries = {
        badState: refuses(() => pr({ state: "draft" })),
        upperState: refuses(() => pr({ state: "Merged" })),
        noSubmission: refuses(() => pr({ submission_no: 0 })),
        noNumber: refuses(() => pr({ pr_number: 0 })),
        shortSha: refuses(() => pr({ commit_sha: "abc" })),
        upperSha: refuses(() => pr({ commit_sha: "A".repeat(40) })),
        noOpening: refuses(() => pr({ opened_at: null })),
        noObservation: refuses(() => pr({ observed_at: null })),
        seenBeforeOpened: refuses(() => pr({ opened_at: 5, observed_at: 4 })),
        unknownTask: refuses(() => pr({ task_id: "tsk_er_missing" })),
      };
      const leftover = sql.exec("SELECT count(*) AS n FROM upstream_pr").one().n;
      pr();
      const merged = !refuses(() => sql.exec("UPDATE upstream_pr SET state = 'merged', observed_at = 2 WHERE task_id = ?", TASK));
      const secondForTask = refuses(() => pr({ pr_number: 43, submission_no: 2 }));
      const numberTwice = refuses(() => pr({ task_id: OTHER_TASK }));
      pr({ task_id: OTHER_TASK, pr_number: 43, state: "closed" });
      return { tries, leftover, merged, secondForTask, numberTwice, states: sql.exec("SELECT task_id, state FROM upstream_pr ORDER BY task_id").toArray() };
    });
    expect(result).toEqual({
      tries: Object.fromEntries(Object.keys(result.tries).map((k) => [k, true])),
      leftover: 0, merged: true, secondForTask: true, numberTwice: true,
      states: [{ task_id: TASK, state: "merged" }, { task_id: OTHER_TASK, state: "closed" }],
    });
  });

  it("keeps one base a task, a commit ID, for a task the room holds", async () => {
    const id = await room();
    const result = await inRoom(id, (sql) => {
      seed(sql);
      const base = (task: string, sha: unknown, at: unknown = 1) => sql.exec("INSERT INTO task_base (task_id, base_sha, recorded_at) VALUES (?, ?, ?)", task, sha, at);
      return {
        shortSha: refuses(() => base(TASK, "abc")),
        noSha: refuses(() => base(TASK, null)),
        noTime: refuses(() => base(TASK, SHA, null)),
        unknownTask: refuses(() => base("tsk_er_missing", SHA)),
        kept: !refuses(() => base(TASK, SHA)),
        twice: refuses(() => base(TASK, "b".repeat(40))),
      };
    });
    expect(result).toEqual({ shortSha: true, noSha: true, noTime: true, unknownTask: true, kept: true, twice: true });
  });
});

describe("D1 0011_upstream_repo_routing.sql (EXISTING-REPO.md, section 9)", () => {
  it("gives a routing row written before it no upstream, and finds a room by its upstream repository or installation", async () => {
    const db = BINDINGS.DB;
    await db.prepare("INSERT INTO repo_room_index (provider, provider_repo_id, workspace_id) VALUES ('github', 987720101, 'ws_er_managed')").run();
    expect(await db.prepare("SELECT upstream_repo_id, upstream_installation_id FROM repo_room_index WHERE provider_repo_id = 987720101").first())
      .toEqual({ upstream_repo_id: null, upstream_installation_id: null });
    await db.prepare("INSERT INTO repo_room_index (provider, provider_repo_id, workspace_id, upstream_repo_id, upstream_installation_id) VALUES ('github', 987720102, 'ws_er_one', 5550101, 7770101)").run();
    await db.prepare("INSERT INTO repo_room_index (provider, provider_repo_id, workspace_id, upstream_repo_id, upstream_installation_id) VALUES ('github', 987720103, 'ws_er_two', 5550102, 7770101)").run();
    expect((await db.prepare("SELECT workspace_id FROM repo_room_index WHERE upstream_repo_id = ?").bind(5550101).all()).results).toEqual([{ workspace_id: "ws_er_one" }]);
    expect((await db.prepare("SELECT workspace_id FROM repo_room_index WHERE upstream_installation_id = ? ORDER BY workspace_id").bind(7770101).all()).results)
      .toEqual([{ workspace_id: "ws_er_one" }, { workspace_id: "ws_er_two" }]);
  });
});
