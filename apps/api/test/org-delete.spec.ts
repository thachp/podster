import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms, nextAlarm } from "./alarm.ts";

// Deleting an organization (decision 278): `POST /v1/orgs/{org}/delete`, reached only with the gateway's facts on
// `org_deletion`, decided in the organization's own object; its alarm's disconnects and erasure; an operator's restore at
// `POST /v1/moderation/organizations/{org}/restore`; and a deleted organization's room refusing its own restore.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; orgs?: string[]; adminOrgs?: string[] };
// Listed in the test configuration's OPERATORS.
const OPERATOR: Who = { id: "per_operator_one", kind: "person", org: "org_podster" };
const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;
const NAME = "Acme Studio";

async function assertion(who: Who, claims: object = {}) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  return new SignJWT({ kind: who.kind ?? "agent", org: who.org, ...(isAgent ? { gen: 1 } : { orgs: who.orgs ?? [who.org], admin_orgs: who.adminOrgs ?? [] }), ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown, opts: { claims?: object; key?: string | null; raw?: string } = {}) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who, opts.claims ?? {}), "content-type": "application/json" };
  if (method !== "GET" && opts.key !== null) headers["idempotency-key"] = opts.key ?? `od-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : (opts.raw ?? JSON.stringify(body ?? {})) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

const principal = (name: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(name));
const inPrincipal = <T>(name: string, fn: (sql: any) => T) => runInDurableObject(principal(name), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const allIn = (name: string, query: string, ...values: unknown[]) => inPrincipal(name, (sql) => sql.exec(query, ...values).toArray());
/** The organization's delete state, or nothing when no delete was ever written there. */
const stateOf = (org: string) =>
  inPrincipal(org, (sql) => (sql.exec("SELECT name FROM sqlite_master WHERE name = 'org_state'").toArray().length ? sql.exec("SELECT status FROM org_state").toArray() : []));
const room = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));

const quiet: string[] = [];
afterEach(async () => {
  for (const name of quiet.splice(0)) await alarmQuiet(principal(name)).catch(() => undefined);
});

/** A fresh team organization, counted for room slots (`room_limit_applies`), with its creator and the facts they'd assert. */
function team() {
  const org = `org_limit_od_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const creator: Who = { id: `per_od_${org.slice(-8)}`, kind: "person", org, adminOrgs: [org] };
  quiet.push(org);
  const facts = (over: object = {}) => ({
    org_deletion: { org, name: NAME, personal: false, caller_is_member: true, caller_is_admin: true, caller_is_original_creator: true, admin_count: 1, agents: [], ...over },
  });
  return { org, creator, facts };
}

const del = (org: string, who: Who, claims: object, body: object = { confirm_name: NAME }, opts: { key?: string | null } = {}) =>
  api(who, "POST", `/v1/orgs/${org}/delete`, body, { claims, ...opts });

async function registerAgent(org: string, id: string) {
  const res = await SELF.fetch(`https://api.internal/v1/agents/${id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion({ id: `per_reg_${org.slice(-8)}`, kind: "person", org, adminOrgs: [org] }) }, body: JSON.stringify({ org_id: org, name: id }) });
  expect(res.status).toBe(200);
  quiet.push(id);
}

describe("who may delete an organization", () => {
  it("refuses without the gateway's facts, for an agent, for another organization's facts, and per the rule", async () => {
    const { org, creator, facts } = team();
    // No facts: a dashboard request forwarded as it is.
    expect((await del(org, creator, {})).code).toBe("not_allowed");
    // An agent, even with facts.
    const agent = `agt_od_x_${org.slice(-8)}`;
    await registerAgent(org, agent);
    expect((await del(org, { id: agent, org }, facts())).code).toBe("not_allowed");
    // Facts for a different organization than the path.
    expect((await del(org, creator, { org_deletion: { ...facts().org_deletion, org: "org_limit_od_other" } })).code).toBe("not_allowed");
    // The rule, as the gateway's facts state it.
    const outsider = await del(org, creator, facts({ caller_is_member: false, caller_is_admin: false, caller_is_original_creator: false }));
    expect([outsider.status, outsider.code]).toEqual([404, "not_found"]);
    const personal = await del(org, creator, facts({ personal: true }));
    expect([personal.status, personal.code]).toEqual([403, "personal_organization"]);
    expect((await del(org, creator, facts({ caller_is_admin: false, caller_is_original_creator: false }))).code).toBe("not_allowed");
    // A second admin who didn't create it, a demoted creator, and a rejoined creator beside another admin.
    expect((await del(org, creator, facts({ caller_is_original_creator: false, admin_count: 2 }))).code).toBe("not_allowed");
    expect(await stateOf(org)).toEqual([]);
    // The only admin may, without having created it.
    const only = await del(org, creator, facts({ caller_is_original_creator: false, admin_count: 1 }));
    expect([only.status, only.body]).toEqual([200, { status: "deleted" }]);
  });

  it("lets the original creator delete over other admins", async () => {
    const { org, creator, facts } = team();
    const done = await del(org, creator, facts({ admin_count: 3 }));
    expect(done.status, done.text).toBe(200);
  });

  it("refuses a wrong name, a missing or extra field, and a missing key", async () => {
    const { org, creator, facts } = team();
    for (const typed of ["acme studio", ` ${NAME}`, `${NAME} `, "Acme", ""]) {
      const r = await del(org, creator, facts(), { confirm_name: typed });
      expect([r.status, r.code], typed).toEqual([409, "name_mismatch"]);
    }
    expect((await del(org, creator, facts(), {})).code).toBe("invalid_argument");
    expect((await del(org, creator, facts(), { confirm_name: NAME, cascade: true })).code).toBe("invalid_argument");
    expect((await del(org, creator, facts(), { confirm_name: NAME }, { key: null })).code).toBe("idempotency_key_required");
    expect(await stateOf(org)).toEqual([]);
  });
});

describe("an organization with workrooms", () => {
  it("is refused while any room holds its slot, with the rooms' IDs, and deleted once they're gone", async () => {
    const { org, creator, facts } = team();
    const made = await api(creator, "POST", "/v1/workspaces", { name: "Billing" });
    expect(made.status, made.text).toBe(200);
    const id: string = made.body.id;
    await manualAlarms(room(id));
    const archived = await api(creator, "POST", "/v1/workspaces", { name: "Old" });
    const old: string = archived.body.id;
    await manualAlarms(room(old));
    const version = async (ws: string) => (await api(creator, "GET", `/v1/workspaces/${ws}`)).body.policy_version as number;
    expect((await api(creator, "POST", `/v1/workspaces/${old}/archive`, { policy_version: await version(old) })).status).toBe(200);
    const refused = await del(org, creator, facts());
    expect([refused.status, refused.code]).toEqual([409, "organization_has_workrooms"]);
    expect([...refused.body.workspace_ids].sort()).toEqual([id, old].sort());
    // Nothing was written, so a wrong name is still said first, and lists nothing.
    const mistyped = await del(org, creator, facts(), { confirm_name: "nope" });
    expect([mistyped.code, mistyped.body.workspace_ids]).toEqual(["name_mismatch", undefined]);
    // Each room is deleted by its owner; its alarm gives the slot back; then the organization may go.
    for (const ws of [id, old]) {
      expect((await api(creator, "POST", `/v1/workspaces/${ws}/delete`, { policy_version: await version(ws), confirm_name: ws === id ? "Billing" : "Old" })).status).toBe(200);
      for (let n = 0; n < 3; n++) await alarmPass(room(ws));
      await alarmQuiet(room(ws));
    }
    expect(await allIn(org, "SELECT workspace_id FROM org_room")).toEqual([]);
    expect((await del(org, creator, facts())).status).toBe(200);
  });
});

describe("what a delete commits", () => {
  it("in one transaction: deleted with its window, release taken, an ID-only event, the agents listed, the answer kept", async () => {
    const { org, creator, facts } = team();
    const agent = `agt_od_${org.slice(-8)}`;
    await registerAgent(org, agent);
    const k = `od-${crypto.randomUUID()}`;
    const first = await del(org, creator, facts({ agents: [agent] }), { confirm_name: NAME }, { key: k });
    expect(first.status, first.text).toBe(200);
    const [state] = await allIn(org, "SELECT status, deleted_at, deleted_by, switch_was_granted, erased_at FROM org_state");
    expect(state).toMatchObject({ status: "deleted", deleted_by: creator.id, switch_was_granted: 1, erased_at: null });
    expect(await allIn(org, "SELECT granted, generation, last_take FROM org_release_switch")).toEqual([{ granted: 0, generation: 1, last_take: 1 }]);
    expect(await allIn(org, "SELECT type, actor_id FROM org_event")).toEqual([{ type: "organization.deleted", actor_id: creator.id }]);
    expect(await allIn(org, "SELECT agent_id FROM org_agent_disconnect")).toEqual([{ agent_id: agent }]);
    // Nothing anywhere holds the name.
    const dump = JSON.stringify(await allIn(org, "SELECT * FROM org_event")) + JSON.stringify(await allIn(org, "SELECT * FROM org_state")) + JSON.stringify(await allIn(org, "SELECT * FROM org_command"));
    expect(dump).not.toContain(NAME);
    // The same key gets the first answer, another name under it is a mismatch, and a new key finds it deleted.
    expect(await del(org, creator, facts({ agents: [agent] }), { confirm_name: NAME }, { key: k })).toEqual(first);
    expect((await del(org, creator, facts(), { confirm_name: "Other" }, { key: k })).code).toBe("idempotency_mismatch");
    const again = await del(org, creator, facts());
    expect([again.status, again.code]).toEqual([409, "organization_deleted"]);
    // The gateway's recovery question, which decides nothing.
    const check = await del(org, creator, facts({ check_only: true }), {}, { key: k });
    // The runtime may already have run the organization's alarm, which disconnects the agent.
    expect(check.body).toMatchObject({ deleted: true, by_this_key: true });
    expect([[agent], []]).toContainEqual(check.body.undisconnected);
    expect((await del(org, creator, facts({ check_only: true }), {}, { key: "another" })).body).toMatchObject({ deleted: true, by_this_key: false });
    // Once its alarm has disconnected the agent, none is left.
    await alarmPass(principal(org));
    expect((await del(org, creator, facts({ check_only: true }), {}, { key: k })).body.undisconnected).toEqual([]);
  });

  it("refuses every organization-scoped command while deleted", async () => {
    const { org, creator, facts } = team();
    expect((await del(org, creator, facts())).status).toBe(200);
    const made = await api(creator, "POST", "/v1/workspaces", { name: "After" });
    expect([made.status, made.code]).toEqual([409, "organization_deleted"]);
    // An operator's delegation set too, whatever the switch for managed repositories says.
    const delegation = await api(OPERATOR, "PUT", `/v1/orgs/${org}/provisioning-delegation`, { granted: false });
    expect([delegation.status, delegation.code]).toEqual([409, "organization_deleted"]);
  });

  it("registers no new agent for it, by an admin's register or a Runner pairing, and keeps one already there", async () => {
    const { org, creator, facts } = team();
    const kept = `agt_odk_${org.slice(-8)}`;
    await registerAgent(org, kept);
    expect((await del(org, creator, facts({ agents: [kept] }))).status).toBe(200);
    const fresh = `agt_odn_${org.slice(-8)}`;
    const registered = await api(creator, "PUT", `/v1/agents/${fresh}`, { org_id: org, name: "late" });
    expect([registered.status, registered.code]).toEqual([409, "organization_deleted"]);
    expect(await allIn(fresh, "SELECT name FROM sqlite_master WHERE name = 'connection'")).toEqual([]);
    // One registered before keeps answering its register with what it holds.
    expect((await api(creator, "PUT", `/v1/agents/${kept}`, { org_id: org, name: kept })).status).toBe(200);
    const code = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const started = await api(creator, "POST", "/v1/pairing", { org_id: org, plugin_host_id: `host_${org.slice(-8)}`, code });
    expect([started.status, started.code]).toEqual([409, "organization_deleted"]);
  });

  it("disconnects its agents from the organization's alarm, once each, and the agent's own requests stop", async () => {
    const { org, creator, facts } = team();
    const agent = `agt_od_${org.slice(-8)}`;
    const elsewhere = `agt_od_other_${org.slice(-6)}`;
    await registerAgent(org, agent);
    await registerAgent("org_limit_od_elsewhere", elsewhere);
    // An agent the facts list that belongs to another organization is left alone, and its row settles.
    expect((await del(org, creator, facts({ agents: [agent, elsewhere, "agt_od_never_registered"] }))).status).toBe(200);
    // The delete arms the organization's alarm due at once, and the runtime runs an organization's alarm on its own
    // (only rooms take `manualAlarms`), so by now the agent may already be disconnected. The pass below waits out such
    // a run and then runs alone, so what follows doesn't depend on which of them got there first.
    const before = await api({ id: agent, org }, "GET", `/v1/agents/${agent}`);
    expect([[200, undefined], [403, "agent_disconnected"]]).toContainEqual([before.status, before.code]);
    await alarmPass(principal(org));
    const rowsAfter = await allIn(org, "SELECT agent_id, done_at IS NOT NULL AS done FROM org_agent_disconnect ORDER BY agent_id");
    expect(rowsAfter.every((row: any) => row.done === 1)).toBe(true);
    const [conn] = await allIn(agent, "SELECT status, generation FROM connection");
    expect(["disconnecting", "disconnected"]).toContain(conn.status);
    expect(conn.generation).toBe(2);
    expect((await api({ id: agent, org }, "GET", `/v1/agents/${agent}`)).code).toBe("agent_disconnected");
    expect(await allIn(elsewhere, "SELECT status, generation FROM connection")).toEqual([{ status: "active", generation: 1 }]);
    // Running again calls nobody and changes nothing.
    await alarmPass(principal(org));
    expect((await allIn(agent, "SELECT generation FROM connection"))[0].generation).toBe(2);
    // Its next wake is the erasure, 7 days on.
    const [{ deleted_at }] = await allIn(org, "SELECT deleted_at FROM org_state");
    expect(await nextAlarm(principal(org))).toBe(deleted_at + SEVEN_DAYS);
  });
});

describe("the erasure and an operator's restore", () => {
  const restore = (org: string, who: Who, k?: string) => api(who, "POST", `/v1/moderation/organizations/${org}/restore`, {}, { key: k });
  const at = (org: string, now: number) =>
    inPrincipal(org, (sql) => {
      sql.exec("CREATE TABLE IF NOT EXISTS test_org_now (at INTEGER)");
      sql.exec("DELETE FROM test_org_now");
      sql.exec("INSERT INTO test_org_now (at) VALUES (?)", now);
    });

  it("is a Podster operator's, brings it back as it was with release given back, records Podster, and keeps agents disconnected", async () => {
    const { org, creator, facts } = team();
    const agent = `agt_odr_${org.slice(-8)}`;
    await registerAgent(org, agent);
    expect((await del(org, creator, facts({ agents: [agent] }))).status).toBe(200);
    await alarmPass(principal(org));
    const other = `agt_odr_other_${org.slice(-6)}`;
    await registerAgent("org_limit_od_elsewhere", other);
    for (const who of [creator, { id: other, org: "org_limit_od_elsewhere" } as Who, { id: "per_od_outsider", kind: "person", org: "org_x" } as Who]) {
      const r = await restore(org, who);
      expect([r.status, r.code], who.id).toEqual([403, "not_allowed"]);
    }
    // Its own disconnected agent can't even ask.
    expect((await restore(org, { id: agent, org })).code).toBe("agent_disconnected");
    expect((await api(OPERATOR, "POST", `/v1/moderation/organizations/${org}/restore`, {}, { key: null })).code).toBe("idempotency_key_required");
    const k = `odr-${crypto.randomUUID()}`;
    const first = await restore(org, OPERATOR, k);
    expect(first.status, first.text).toBe(200);
    expect(first.body).toEqual({ status: "restored", deleted_by: creator.id });
    expect(await restore(org, OPERATOR, k)).toEqual(first);
    expect((await restore(org, OPERATOR)).code).toBe("invalid_transition");
    expect((await allIn(org, "SELECT status FROM org_state"))[0].status).toBe("active");
    // Release as it was: held before, so given back, the take still on record.
    expect(await allIn(org, "SELECT granted, generation, last_take, set_by FROM org_release_switch")).toEqual([{ granted: 1, generation: 2, last_take: 1, set_by: "podster" }]);
    expect(await allIn(org, "SELECT type, actor_id FROM org_event ORDER BY seq")).toEqual([
      { type: "organization.deleted", actor_id: creator.id },
      { type: "organization.restored", actor_id: "podster" },
    ]);
    // Its agents stay disconnected, for an admin to reconnect.
    expect(["disconnecting", "disconnected"]).toContain((await allIn(agent, "SELECT status FROM connection"))[0].status);
    // And it makes rooms again.
    const made = await api(creator, "POST", "/v1/workspaces", { name: "Again" });
    expect(made.status, made.text).toBe(200);
    await manualAlarms(room(made.body.id));
  });

  it("closes at 7 days, then the alarm erases what's left to IDs and times", async () => {
    const { org, creator, facts } = team();
    expect((await del(org, creator, facts())).status).toBe(200);
    const [{ deleted_at }] = await allIn(org, "SELECT deleted_at FROM org_state");
    await at(org, deleted_at + SEVEN_DAYS - 1);
    await alarmPass(principal(org));
    expect((await allIn(org, "SELECT erased_at FROM org_state"))[0].erased_at).toBeNull();
    await at(org, deleted_at + SEVEN_DAYS);
    const due = await restore(org, OPERATOR);
    expect([due.status, due.code]).toEqual([409, "restore_window_closed"]);
    await alarmPass(principal(org));
    expect(await allIn(org, "SELECT status, erased_at FROM org_state")).toEqual([{ status: "deleted", erased_at: deleted_at + SEVEN_DAYS }]);
    // The delete's own answer stays, true for good now.
    expect(await allIn(org, "SELECT count(*) AS n FROM org_command")).toEqual([{ n: 1 }]);
    await inPrincipal(org, (sql) => sql.exec("DROP TABLE test_org_now"));
    expect((await restore(org, OPERATOR)).code).toBe("restore_window_closed");
    // Nothing more is owed.
    await alarmPass(principal(org));
    expect(await nextAlarm(principal(org))).toBeNull();
  });

  it("never replays a kept answer across a restore: the old delete key decides again, and so does an old restore key", async () => {
    const { org, creator, facts } = team();
    const deleteKey = `odk-${crypto.randomUUID()}`;
    const restoreKey = `odr-${crypto.randomUUID()}`;
    expect((await del(org, creator, facts(), { confirm_name: NAME }, { key: deleteKey })).status).toBe(200);
    expect((await restore(org, OPERATOR, restoreKey)).status).toBe(200);
    // The gateway's question under the old key: not deleted, and not by it.
    expect((await del(org, creator, facts({ check_only: true }), {}, { key: deleteKey })).body).toMatchObject({ deleted: false, by_this_key: false });
    // A replay of the old delete key is decided again, so its answer is true of the organization.
    const replayed = await del(org, creator, facts(), { confirm_name: NAME }, { key: deleteKey });
    expect(replayed.status).toBe(200);
    expect(await stateOf(org)).toEqual([{ status: "deleted" }]);
    // And the old restore key, after that new delete, restores for real rather than answering from the first time.
    const again = await restore(org, OPERATOR, restoreKey);
    expect(again.status, again.text).toBe(200);
    expect(await stateOf(org)).toEqual([{ status: "active" }]);
    expect((await allIn(org, "SELECT type FROM org_event ORDER BY seq")).map((row: any) => row.type)).toEqual(["organization.deleted", "organization.restored", "organization.deleted", "organization.restored"]);
  });

  it("refuses a deleted room's restore while its organization is deleted, and allows it once the organization is back", async () => {
    const { org, creator, facts } = team();
    const made = await api(creator, "POST", "/v1/workspaces", { name: "Kept" });
    const id: string = made.body.id;
    await manualAlarms(room(id));
    const version = (await api(creator, "GET", `/v1/workspaces/${id}`)).body.policy_version as number;
    expect((await api(creator, "POST", `/v1/workspaces/${id}/delete`, { policy_version: version, confirm_name: "Kept" })).status).toBe(200);
    for (let n = 0; n < 3; n++) await alarmPass(room(id));
    expect((await del(org, creator, facts())).status).toBe(200);
    const refused = await api(OPERATOR, "POST", `/v1/moderation/workspaces/${id}/restore`, {});
    expect([refused.status, refused.code]).toEqual([409, "organization_deleted"]);
    expect(await allIn(org, "SELECT workspace_id FROM org_room")).toEqual([]);
    expect((await restore(org, OPERATOR)).status).toBe(200);
    const back = await api(OPERATOR, "POST", `/v1/moderation/workspaces/${id}/restore`, {});
    expect(back.status, back.text).toBe(200);
    await alarmQuiet(room(id));
  });
});
