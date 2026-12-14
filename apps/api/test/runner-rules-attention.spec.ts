import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";

// `listRunnerRulesAttention` (issue 1046, Today's cards): a person's own controlled agents that rooms' Runner rules hold,
// across rooms, in one read. The listing read model only names rooms to ask; each room answers from its own state, with
// exactly what `getRunnerRulesStatus` gives that agent's controller, so nothing here is wider than that read.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[] };
const ORG = "org_rra";
/** The room's owner, an admin of the agents' organization, so a controller of its agents too. */
const OWNER: Who = { id: "per_rra_owner", kind: "person", org: ORG, adminOrgs: [ORG] };
/** A human admin of the room who doesn't administer the organization: no control of its agents. */
const ADMIN: Who = { id: "per_rra_admin", kind: "person", org: ORG, adminOrgs: [] };
const MEMBER: Who = { id: "per_rra_member", kind: "person", org: ORG, adminOrgs: [] };
/** An admin of the agents' organization with no place in the rooms: their controller (ruling 27). */
const CONTROLLER: Who = { id: "per_rra_controller", kind: "person", org: ORG, adminOrgs: [ORG] };
/** An admin of another organization. */
const STRANGER: Who = { id: "per_rra_stranger", kind: "person", org: "org_rra_x", adminOrgs: ["org_rra_x"] };
/** Confirmed revision 1, which a change to revision 2 now holds: `pending`, and refused tasks until it confirms. */
const HELD: Who = { id: "agt_rra_held", org: ORG };
/** Couldn't apply revision 2. */
const FAILED: Who = { id: "agt_rra_failed", org: ORG };
/** Applied revision 2: nothing to do. */
const APPLIED: Who = { id: "agt_rra_applied", org: ORG };
/** Never confirmed: not held (ruling 89 (2)), and maybe not a Runner at all. */
const FRESH: Who = { id: "agt_rra_fresh", org: ORG };
const AGENTS = [HELD, FAILED, APPLIED, FRESH];

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const claims = (who.kind ?? "agent") === "agent"
    ? { kind: "agent", org: who.org, gen: 1 }
    : { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 } };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = `rra-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code, text };
}

const roomStub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = (id: string, fn: (sql: any) => unknown) => runInDurableObject(roomStub(id), (_: any, state: any) => fn(state.storage.sql));
const version = async (id: string) => (await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.policy_version;
const ATTENTION = "/v1/me/runner-rules/attention";
/** The caller's attention rows from one room, in agent order. */
const rowsIn = async (who: Who, room: string) => {
  const read = await api(who, "GET", ATTENTION);
  expect(read.status, read.text).toBe(200);
  return (read.body.agents as any[]).filter((row) => row.workspace_id === room);
};

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  for (const who of AGENTS) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${who.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(CONTROLLER) }, body: JSON.stringify({ org_id: ORG, name: who.id }) });
    if (res.status !== 200) throw new Error(`register ${who.id}: ${res.status}`);
  }
});

const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(roomStub(id));
});

/** Lists a room in the listing read model for `who`, as the room's outbox leaves it. */
const index = (room: string, who: Who, role = "member") =>
  BINDINGS.DB.prepare("INSERT OR IGNORE INTO membership_index (workspace_id, principal_id, org_id, role, workspace_name, removed, updated_seq) VALUES (?, ?, ?, ?, 'Listed', 0, 1)")
    .bind(room, who.id, who.org, role).run();

/** A room with the four agents and two people, its rules at `revision` (0 for none) and each agent's status row as named. */
async function room(revision: number) {
  const made = await api(OWNER, "POST", "/v1/workspaces", { name: "Rules attention" });
  expect(made.status, made.text).toBe(200);
  const id: string = made.body.id;
  madeRooms.push(id);
  await manualAlarms(roomStub(id));
  for (const who of AGENTS) {
    const r = await api(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: who.id, kind: "agent", org_id: ORG, role: "member", policy_version: await version(id) });
    expect(r.status, `add ${who.id}: ${r.text}`).toBe(200);
    await index(id, who);
  }
  await inRoom(id, (sql) => {
    for (const [who, role] of [[MEMBER, "member"], [ADMIN, "admin"]] as const) {
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, ?, ?, 1)", who.id, who.org, role, OWNER.id);
    }
  });
  for (let r = 1; r <= revision; r++) {
    const set = await api(OWNER, "PUT", `/v1/workspaces/${id}/runner-rules`, { policy_version: await version(id), require_attended: true, max_run_minutes: 30 + r });
    expect([set.status, set.body?.revision], set.text).toEqual([200, r]);
  }
  if (revision > 0) {
    await inRoom(id, (sql) => {
      const insert = "INSERT INTO runner_rules_status (agent_id, applied_revision, failed_revision, failed_code, effective_attended, effective_shell, effective_outputs_held, effective_run_limit_minutes, effective_allowed_sites, confirmed_repo_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
      sql.exec(insert, HELD.id, revision - 1 || 1, 0, null, 1, 0, 1, 45, 2, 41, 11);
      sql.exec(insert, FAILED.id, 0, revision, "runner_update_needed", null, null, null, null, null, null, 12);
      sql.exec(insert, APPLIED.id, revision, 0, null, 0, 1, 0, 60, 3, null, 13);
    });
  }
  return id;
}

describe("listRunnerRulesAttention", () => {
  it("gives a controller only their agents that the rules hold, exactly as getRunnerRulesStatus gives each, with the room", async () => {
    const id = await room(2);
    for (const who of [CONTROLLER, OWNER]) {
      const rows = await rowsIn(who, id);
      expect(rows.map((r) => [r.agent_id, r.status, r.code])).toEqual([
        [FAILED.id, "not_applied", "runner_update_needed"],
        [HELD.id, "pending", null],
      ]);
      for (const row of rows) {
        const one = await api(who, "GET", `/v1/workspaces/${id}/runner-rules/status/${row.agent_id}`);
        expect(one.status, one.text).toBe(200);
        // The room's own name, from its state, not the listing's.
        expect(row).toEqual({ ...one.body, workspace_id: id, workspace_name: "Rules attention" });
      }
    }
    // What the Runner reported of its effective policy goes to the controller, as on the one-agent read.
    expect((await rowsIn(CONTROLLER, id)).find((r) => r.agent_id === HELD.id).effective).toEqual({ attended: true, shell: false, outputs_held: true, run_limit_minutes: 45, allowed_sites: 2 });
    // So does the repository it last confirmed (ruling 103), and only where it reported one.
    const held = await rowsIn(CONTROLLER, id);
    expect(held.map((r) => [r.agent_id, r.confirmed_repository_id])).toEqual([[FAILED.id, undefined], [HELD.id, 41]]);
  });

  it("gives none to a room admin or member who doesn't control the agents, nor to an admin of another organization", async () => {
    const id = await room(2);
    for (const who of [ADMIN, MEMBER, STRANGER]) {
      await index(id, who, who === ADMIN ? "admin" : "member");
      expect([who.id, await rowsIn(who, id)]).toEqual([who.id, []]);
    }
    // The room still shows its admin the status list, which never carries the machine's effective policy.
    expect((await api(ADMIN, "GET", `/v1/workspaces/${id}/runner-rules/status`)).status).toBe(200);
  });

  it("gives no rows where the room has no rules, or is archived", async () => {
    const none = await room(0);
    expect(await rowsIn(CONTROLLER, none)).toEqual([]);
    const archived = await room(2);
    expect((await api(OWNER, "POST", `/v1/workspaces/${archived}/archive`, { policy_version: await version(archived) })).status).toBe(200);
    expect(await rowsIn(CONTROLLER, archived)).toEqual([]);
  });

  it("decides from the room's state, not the listing: a stale row shows nothing, and a room that was never made isn't a failure", async () => {
    const id = await room(2);
    // An agent the listing still names after it left: the room's departure deleted its status row, and it isn't here.
    expect((await api(OWNER, "DELETE", `/v1/workspaces/${id}/members/${HELD.id}`, { policy_version: await version(id) })).status).toBe(200);
    expect((await rowsIn(CONTROLLER, id)).map((r) => r.agent_id)).toEqual([FAILED.id]);
    // A listed room that was never made answers nothing and doesn't make the answer incomplete.
    await index("ws_rra_never_made", HELD);
    const read = await api(CONTROLLER, "GET", ATTENTION);
    expect([read.status, read.body.incomplete, read.body.truncated]).toEqual([200, false, false]);
    expect(read.body.agents.some((r: any) => r.workspace_id === "ws_rra_never_made")).toBe(false);
  });

  it("counts only well-formed organization IDs toward the 50-organization cap, so malformed ones don't make it truncated", async () => {
    const id = await room(2);
    // 50 organizations it can read, the agents' among them, plus one ID that's skipped as malformed: nothing is cut.
    const others = Array.from({ length: 49 }, (_, n) => `org_rra_more_${n}`);
    const atCap: Who = { ...CONTROLLER, adminOrgs: [ORG, ...others, "org rra bad!"] };
    const read = await api(atCap, "GET", ATTENTION);
    expect([read.status, read.body.truncated, read.body.incomplete], read.text).toEqual([200, false, false]);
    expect(read.body.agents.filter((r: any) => r.workspace_id === id).map((r: any) => r.agent_id)).toEqual([FAILED.id, HELD.id]);
    // One more well-formed organization is over the cap, and says so.
    const overCap: Who = { ...CONTROLLER, adminOrgs: [ORG, ...others, "org_rra_more_49"] };
    expect((await api(overCap, "GET", ATTENTION)).body.truncated).toBe(true);
  });

  it("logs a room that fails by its ID and how it failed only, and says the answer is incomplete (PR 1135)", async () => {
    const id = await room(2);
    const good = await room(2);
    // Tools out of core's order: the table's CHECKs take it, core never wrote it, so the room's answer fails.
    await inRoom(id, (sql) => sql.exec(`UPDATE runner_rules SET tools = 'edit,read'`));
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    try {
      const read = await api(CONTROLLER, "GET", ATTENTION);
      expect([read.status, read.body.incomplete], read.text).toEqual([200, true]);
      expect(read.body.agents.some((r: any) => r.workspace_id === id)).toBe(false);
      // The other room still answers.
      expect(read.body.agents.filter((r: any) => r.workspace_id === good).map((r: any) => r.agent_id)).toEqual([FAILED.id, HELD.id]);
    } finally {
      vi.restoreAllMocks();
    }
    const logged = lines.filter((l) => l.includes("runner_rules_attention.room_unanswered")).map((l) => JSON.parse(l));
    expect(logged).toEqual([{ event: "runner_rules_attention.room_unanswered", workspace_id: id, status: 500 }]);
    // Nothing of the rules or the room's answer is in any line.
    expect(lines.join("\n")).not.toContain("edit,read");
  });

  it("is people only: an agent credential gets person_only", async () => {
    const read = await api(HELD, "GET", ATTENTION);
    expect([read.status, read.code]).toEqual([403, "person_only"]);
  });
});
