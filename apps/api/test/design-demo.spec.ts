import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm";

// Design and the Demo site, slice G4a (issue 979, docs/spec/DESIGN-DEMO.md; rulings 71, 72 and 78): the room's Design
// switch, the Demo read, its access setting, Demo grants and a task's design references, behind `DESIGN_DEMOS`. Off by
// default and locked off on an existing repository; the owner or a human admin, people only, switch it, set access and
// give grants; going public in a private room is the owner's alone; while it's off, writes that publish or change what's
// served answer `design_off`, and takedowns stay allowed. A host is named only to who may view it, and a draft's never to
// an agent. Publishing, making current, retiring and approval are slice G4b's, so their revisions are written here
// directly. Nothing here calls Cloudflare or GitHub, and nothing here has run against staging.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };

async function assertion(who: Who) {
  // One clock reading signs the token's issue and expiry.
  const now = Math.floor(Date.now() / 1000);
  const claims = who.kind === "agent"
    ? { kind: "agent", org: who.org, gen: 1 }
    : { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 } };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = `dsg-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray());

/** `DESIGN_DEMOS` switched on for the test Worker while `run` runs. */
async function switchedOn<T>(run: () => Promise<T>): Promise<T> {
  await BINDINGS.DB.prepare("CREATE TABLE test_design_demos_on (x INTEGER)").run();
  try { return await run(); } finally { await BINDINGS.DB.prepare("DROP TABLE test_design_demos_on").run(); }
}

const AGENT: Who = { id: "agt_dsg_designer", org: "org_dsg_agents", kind: "agent" };
const DOMAIN = "apps-test.example";
let rooms = 0;
const made: string[] = [];

type Room = { room: string; owner: Who; admin: Who; member: Who; guest: Who; outsider: Who };
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_dsg_${n}`;
  const owner: Who = { id: `per_dsg_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Design" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const admin: Who = { id: `per_dsg_adm_${n}`, org };
  const member: Who = { id: `per_dsg_mem_${n}`, org };
  const guest: Who = { id: `per_dsg_gst_${n}`, org };
  const outsider: Who = { id: `per_dsg_out_${n}`, org: `org_dsg_out_${n}` };
  await inRoom(id, (sql) => {
    const add = (who: Who, kind: string, role: string) =>
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, ?, ?, ?, ?, 1)", who.id, kind, who.org, role, owner.id);
    const grant = (who: Who, tasks: string) =>
      sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, ?, 'all', 'all', 'when_named', ?, 1)", who.id, tasks, owner.id);
    add(admin, "person", "admin");
    add(member, "person", "member");
    grant(member, "all_create");
    add(guest, "person", "guest");
    grant(guest, "own");
    add(AGENT, "agent", "member");
    grant(AGENT, "all_create");
    // A design task the agent was given, and one nobody limited sees.
    sql.exec("INSERT INTO task (id, title, instructions, requester_id, assignee_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_dsg_design', 'Mock up checkout', 'x', ?, ?, ?, 'accepted', 4, 1, 1)", owner.id, AGENT.id, owner.id);
    sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_dsg_other', 'Build checkout', 'x', ?, ?, 'open', 2, 1, 1)", owner.id, owner.id);
  });
  return { room: id, owner, admin, member, guest, outsider };
}

const path = (r: Room, rest: string) => `/v1/workspaces/${r.room}${rest}`;
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];
const policyVersion = async (r: Room) => (await api(r.owner, "GET", `/v1/workspaces/${r.room}`)).body.policy_version as number;
const setDesign = async (r: Room, on: boolean, who: Who = r.owner) => api(who, "PUT", path(r, "/design/settings"), { policy_version: await policyVersion(r), enabled: on });
const demo = (r: Room, who: Who = r.owner) => api(who, "GET", path(r, "/demo"));
const setAccess = async (r: Room, access: string, who: Who = r.owner, version?: number) =>
  api(who, "PUT", path(r, "/demo/access"), { version: version ?? (await demo(r)).body.version, access });
const events = (r: Room, type: string) => all(r.room, "SELECT actor_id, task_id, subject_id FROM event WHERE type = ? ORDER BY seq", type);
/** Who each event of `type` was told to, through the outbox, in order. */
const told = (r: Room, type: string) =>
  all(r.room, "SELECT o.recipient_principal_id AS who FROM outbox o JOIN event e ON e.id = o.event_id WHERE e.type = ? ORDER BY e.seq, o.recipient_principal_id", type).then((rows: any[]) => rows.map((x) => x.who));

const rev = (n: number) => `drv_${String(n).padStart(2, "0").repeat(16)}`;
const SHA = "ab".repeat(20);
const TREE = "cd".repeat(20);
const BLD = `bld_${"ef".repeat(16)}`;
/** Revisions as slice G4b's job would leave them: a served draft of the design task, an approved one, a draft of the hidden
 *  task, one of the default branch made current, and a failed one. */
async function revisions(r: Room) {
  await inRoom(r.room, (sql) => {
    const put = (id: string, label: string | null, task: string | null, source: string, state: string) =>
      sql.exec(`INSERT INTO demo_revision (id, commit_sha, mockup_tree_sha, build_id, label, task_id, submission_no, source, state, requested_by, requested_at, served_at, approved_at, failure_code, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, SHA, state === "failed" ? null : TREE, state === "failed" ? null : BLD, label ?? `dsgfail${id.slice(4, 8)}`, task, task ? 1 : null, source, state, AGENT.id,
        Number(id.slice(4, 6)), state === "failed" ? null : 5, state === "approved" ? 6 : null, state === "failed" ? "demo_path_outside" : null, source === "draft" && state === "served" ? 99 : null);
    put(rev(1), "dsgdraft", "tsk_dsg_design", "draft", "served");
    put(rev(2), "dsgapproved", "tsk_dsg_design", "draft", "approved");
    put(rev(3), "dsghidden", "tsk_dsg_other", "draft", "served");
    put(rev(4), "dsgmain1", null, "default_branch", "served");
    put(rev(5), null, "tsk_dsg_design", "draft", "failed");
    sql.exec("INSERT INTO demo_config (singleton, access, main_label, current_revision_id, version, set_by, set_at) VALUES (1, 'room', 'dsgmain', ?, 1, ?, 1)", rev(4), r.owner.id);
  });
}

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_dsg_registrar", org: AGENT.org, adminOrgs: [AGENT.org] };
  const res = await SELF.fetch(`https://api.internal/v1/agents/${AGENT.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT.org, name: AGENT.id }) });
  if (res.status !== 200) throw new Error(`register ${AGENT.id}: ${res.status}`);
});

describe("Design and the Demo site, slice G4a (issue 979)", () => {
  it("switches Design on for staging alone, to exactly \"true\" with the Demo namespace, and is unset at the top level, which these tests run on", () => {
    // Issue 979's switch PR, once the owner deployed the content Worker with the Demo namespace's binding (2026-12-07).
    // This reads the file: a variable set by hand wouldn't show here.
    const wrangler: string = BINDINGS.TEST_WRANGLER;
    const config = JSON.parse(wrangler.replace(/^\s*\/\/.*$/gm, ""));
    expect(config.env.staging.vars.DESIGN_DEMOS).toBe("true");
    expect(config.env.staging.vars.CONTENT_DEMO_NAMESPACE).toBe("podster-demos");
    // Never production's or the previews' namespace, or no Demo job runs (`Provider::for_demos`).
    expect(config.env.staging.vars.CONTENT_DEMO_NAMESPACE).not.toBe(config.env.staging.vars.CONTENT_PREVIEW_NAMESPACE);
    for (const name of ["DESIGN_DEMOS", "CONTENT_DEMO_NAMESPACE"]) {
      expect(Object.keys(config.vars ?? {}), name).not.toContain(name);
      for (const [environment, settings] of Object.entries(config.env) as [string, any][]) if (environment !== "staging") expect(Object.keys(settings.vars ?? {}), `${environment}: ${name}`).not.toContain(name);
      expect(wrangler.match(new RegExp(`"${name}"\\s*:`, "g")), name).toHaveLength(1);
    }
    expect(BINDINGS.DESIGN_DEMOS).toBeUndefined();
  });

  it("answers as an unknown path while DESIGN_DEMOS is off, whoever asks", async () => {
    const r = await room();
    for (const [method, rest, body] of [
      ["GET", "/design/settings"], ["PUT", "/design/settings", { policy_version: 1, enabled: true }], ["GET", "/demo"],
      ["PUT", "/demo/access", { version: 0, access: "public" }], ["PUT", `/demo/grants/${AGENT.id}`], ["DELETE", `/demo/grants/${AGENT.id}`],
      ["PUT", "/tasks/tsk_dsg_design/design-refs", { version: 4, revision_ids: [] }],
    ] as [string, string, unknown?][]) {
      for (const who of [r.owner, AGENT]) expect(refused(await api(who, method, path(r, rest), body)), `${method} ${rest}`).toEqual([404, "not_found"]);
    }
    expect(await all(r.room, "SELECT count(*) AS n FROM design_setting")).toEqual([{ n: 0 }]);
  });

  it("is off by default; the owner or a human admin turns it, people only; locked off on an existing repository", () => switchedOn(async () => {
    const r = await room();
    expect((await api(r.member, "GET", path(r, "/design/settings"))).body).toEqual({ enabled: false, locked: false, changed_by: null, changed_at: null, can: { switch: false } });
    for (const who of [r.member, r.guest, AGENT]) expect(refused(await setDesign(r, true, who)), who.id).toEqual([403, "not_allowed"]);
    // The settings read is people's (ruling 78), held by the API itself and not only by the gateway's filter.
    expect(refused(await api(AGENT, "GET", path(r, "/design/settings")))).toEqual([403, "not_allowed"]);
    // Someone outside the room isn't told it exists.
    expect(refused(await setDesign(r, true, r.outsider))).toEqual([404, "workspace_not_found"]);
    const on = await setDesign(r, true, r.admin);
    expect([on.status, on.body]).toEqual([200, { enabled: true, locked: false }]);
    // Saving it again changes nothing; one event, for everyone, told to the owner and human admins but whoever switched
    // it, as every Demo event is (section 9.4): here the owner alone, never the member, the guest or the agent.
    expect((await setDesign(r, true)).status).toBe(200);
    expect(await events(r, "design.settings_changed")).toEqual([{ actor_id: r.admin.id, task_id: null, subject_id: null }]);
    expect(await told(r, "design.settings_changed")).toEqual([r.owner.id]);
    const seen = (await api(r.guest, "GET", path(r, "/activity"))).body.events.map((e: any) => e.type);
    expect(seen).toContain("design.settings_changed");
    // Turning it off takes nothing down: the current Demo stays recorded.
    await revisions(r);
    expect((await setDesign(r, false)).body.enabled).toBe(false);
    expect((await demo(r)).body.current_revision_id).toBe(rev(4));
    // A working copy of an existing repository: off and locked, and turning it on is refused.
    await inRoom(r.room, (sql) => {
      sql.exec("INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at) VALUES ('rl_dsg', 'rr_dsg', 'github', 98765, 4242, 'podsterdev/copy', 'public', 'main', 'ready', ?, 1, 1, 1)", r.owner.id);
      sql.exec("INSERT INTO repo_link_source (link_id, source, upstream_repo_id, upstream_owner_id, upstream_installation_id, upstream_default_branch, upstream_visibility) VALUES ('rl_dsg', 'upstream', 77, 78, 79, 'main', 'public')");
    });
    expect(refused(await setDesign(r, true))).toEqual([409, "design_locked"]);
    expect((await api(r.owner, "GET", path(r, "/design/settings"))).body).toMatchObject({ enabled: false, locked: true, can: { switch: false } });
    expect(refused(await setAccess(r, "public"))).toEqual([409, "design_locked"]);
  }));

  it("sets access: public in a private room is the owner's alone, back to Room only raises the epoch, never an agent", () => switchedOn(async () => {
    const r = await room();
    expect(refused(await setAccess(r, "public"))).toEqual([409, "design_off"]);
    await setDesign(r, true);
    for (const who of [r.member, r.guest, AGENT]) expect(refused(await setAccess(r, "public", who)), who.id).toEqual([403, "not_allowed"]);
    expect(refused(await setAccess(r, "public", r.admin))).toEqual([403, "not_allowed"]);
    expect(refused(await setAccess(r, "public", r.owner, 7))).toEqual([409, "version_conflict"]);
    const made = await setAccess(r, "public");
    expect([made.status, made.body]).toEqual([200, { access: "public", version: 1 }]);
    expect(await all(r.room, "SELECT access, access_epoch, version, set_by FROM demo_config")).toEqual([{ access: "public", access_epoch: 0, version: 1, set_by: r.owner.id }]);
    // Back to Room only: an admin may, and the epoch rises.
    const back = await setAccess(r, "room", r.admin);
    expect([back.status, back.body]).toEqual([200, { access: "room", version: 2 }]);
    expect(await all(r.room, "SELECT access, access_epoch FROM demo_config")).toEqual([{ access: "room", access_epoch: 1 }]);
    // A public room: a human admin may make it public.
    await inRoom(r.room, (sql) => sql.exec("UPDATE workspace SET visibility = 'public', public_handle = 'dsg-pub', published_at = 1"));
    expect((await setAccess(r, "public", r.admin)).body).toEqual({ access: "public", version: 3 });
    expect((await events(r, "demo.access_changed")).map((e: any) => e.actor_id)).toEqual([r.owner.id, r.admin.id, r.admin.id]);
    // Off: it can't go public, but going back to Room only is a takedown and still works (ruling 87).
    await setDesign(r, false);
    expect(refused(await setAccess(r, "public"))).toEqual([409, "design_off"]);
    expect((await setAccess(r, "room", r.admin)).body).toEqual({ access: "room", version: 4 });
    expect(await all(r.room, "SELECT access, access_epoch FROM demo_config")).toEqual([{ access: "room", access_epoch: 2 }]);
  }));

  it("makes a public Demo Room only while an operator holds the room down, and writes no serving entry (ruling 87 review)", () => switchedOn(async () => {
    // Only this room's hosts, matched exactly: the labels `revisions` writes, and the main label's. The default partition
    // of the content stand-in is shared with the other spec files that run at the same time (design-demo-job.spec.ts
    // writes Demo entries there), so a count of every `entry.put` there moved with their writes, not this room's, and
    // failed this test under load. Their labels are random 26-character ones, so none can be one of these hosts, where a
    // `dsg` prefix still matched about one in 32768 of them.
    const hosts = new Set(["dsgdraft", "dsgapproved", "dsghidden", "dsgmain1", "dsgmain"].map((label) => `${label}.${DOMAIN}`));
    const entryPuts = async () => ((await (await fetch("https://content-fake.example.com/state")).json()) as { calls?: { op: string; name: string }[] }).calls?.filter((call) => call.op === "entry.put" && hosts.has(call.name)).length ?? 0;
    for (const hold of ["public surface", "Demo label"] as const) {
      const r = await room();
      await setDesign(r, true);
      await revisions(r);
      expect((await setAccess(r, "public")).body, hold).toEqual({ access: "public", version: 2 });
      await inRoom(r.room, (sql) => hold === "public surface"
        ? sql.exec("UPDATE workspace SET suspended_at = 1")
        : sql.exec("INSERT INTO demo_suspension (label, suspended_at, reason) VALUES ('dsgmain', 1, 'abuse')"));
      // Going public is held; going back to Room only is a takedown and isn't.
      expect(refused(await setAccess(r, "public", r.owner, 2)), hold).toEqual([409, hold === "public surface" ? "public_surface_suspended" : "app_suspended"]);
      const [{ access_epoch: before }] = await all(r.room, "SELECT access_epoch FROM demo_config");
      const back = await setAccess(r, "room", r.admin);
      expect([back.status, back.body], hold).toEqual([200, { access: "room", version: 3 }]);
      expect(await all(r.room, "SELECT access, access_epoch FROM demo_config"), hold).toEqual([{ access: "room", access_epoch: before + 1 }]);
      expect((await events(r, "demo.access_changed")).map((e: any) => e.actor_id), hold).toEqual([r.owner.id, r.admin.id]);
      // The rewrite it owes writes no serving entry while the hold stands: the owing is dropped.
      expect(await all(r.room, "SELECT count(*) AS n FROM demo_rewrite"), hold).toEqual([{ n: 1 }]);
      const puts = await entryPuts();
      // A pass works one Demo job; an expired draft's retire comes first.
      for (let n = 0; n < 3; n += 1) await alarmPass(stub(r.room));
      expect(await entryPuts(), hold).toBe(puts);
      expect(await all(r.room, "SELECT count(*) AS n FROM demo_rewrite"), hold).toEqual([{ n: 0 }]);
    }
  }));

  it("lists a public Demo in the room's visibility read, keeps it public when the room goes private, and makes it Room only by its own command (ruling 87)", async () => {
    const r = await room();
    const visibility = (who: Who = r.owner) => api(who, "GET", path(r, "/visibility"));
    await switchedOn(async () => {
      await setDesign(r, true);
      await revisions(r);
      await inRoom(r.room, (sql) => sql.exec("UPDATE workspace SET visibility = 'public', public_handle = 'dsg-pub87', published_at = 1"));
      // Room only: nothing to list.
      expect((await visibility()).body.public_demos).toEqual([]);
      expect((await setAccess(r, "public")).body).toEqual({ access: "public", version: 2 });
      // Public: the owner and a human admin, who may make the room private, read its version and main host.
      const listed = [{ version: 2, host: `dsgmain.${DOMAIN}`, custom_hostname: null }];
      expect((await visibility()).body.public_demos).toEqual(listed);
      expect((await visibility(r.admin)).body.public_demos).toEqual(listed);
      // A member reads the room's visibility alone (decision 275); a guest and an agent nothing.
      expect((await visibility(r.member)).body).toEqual({ visibility: "public" });
      for (const who of [r.guest, AGENT]) expect(refused(await visibility(who)), who.id).toEqual([403, "not_allowed"]);
      // The room goes private: the Demo stays public, and the answer says so.
      const gone = await api(r.admin, "PUT", path(r, "/visibility"), { visibility: "private" });
      expect([gone.status, gone.body.visibility, gone.body.public_demos]).toEqual([200, "private", listed]);
      expect(await all(r.room, "SELECT access, version FROM demo_config")).toEqual([{ access: "public", version: 2 }]);
      // Nothing current: still listed, with no host.
      await inRoom(r.room, (sql) => sql.exec("UPDATE demo_config SET current_revision_id = NULL"));
      expect((await visibility()).body.public_demos).toEqual([{ version: 2, host: null, custom_hostname: null }]);
      // Making it Room only is the Demo's own command, with that version, through policy and core: a takedown, so it
      // works with Design off too.
      await setDesign(r, false);
      expect((await setAccess(r, "room", r.admin, 2)).body).toEqual({ access: "room", version: 3 });
      expect((await visibility()).body.public_demos).toEqual([]);
      // Public again, for the read with DESIGN_DEMOS off below.
      await setDesign(r, true);
      expect((await setAccess(r, "public")).status).toBe(200);
    });
    // DESIGN_DEMOS off: the Demo's command isn't there, so the read lists nothing.
    expect((await visibility()).body.public_demos).toEqual([]);
  });

  it("gives and takes Demo grants: the owner or a human admin, to a current participant; taking one back works while off", () => switchedOn(async () => {
    const r = await room();
    const grant = (who: Who, principal: string, give = true) => api(who, give ? "PUT" : "DELETE", path(r, `/demo/grants/${principal}`));
    expect(refused(await grant(r.owner, AGENT.id))).toEqual([409, "design_off"]);
    await setDesign(r, true);
    for (const who of [r.member, r.guest, AGENT]) expect(refused(await grant(who, AGENT.id)), who.id).toEqual([403, "not_allowed"]);
    expect(refused(await grant(r.owner, r.outsider.id))).toEqual([404, "not_found"]);
    expect((await grant(r.admin, AGENT.id)).body).toEqual({ principal_id: AGENT.id, granted: true });
    expect((await grant(r.owner, r.guest.id)).body).toEqual({ principal_id: r.guest.id, granted: true });
    expect((await grant(r.owner, AGENT.id)).status).toBe(200);
    expect(await all(r.room, "SELECT principal_id, granted_by FROM demo_grant ORDER BY principal_id")).toEqual([{ principal_id: AGENT.id, granted_by: r.admin.id }, { principal_id: r.guest.id, granted_by: r.owner.id }]);
    await setDesign(r, false);
    expect(refused(await grant(r.owner, r.member.id))).toEqual([409, "design_off"]);
    expect((await grant(r.owner, AGENT.id, false)).body).toEqual({ principal_id: AGENT.id, granted: false });
    expect(await events(r, "demo.grant_changed")).toEqual([
      { actor_id: r.admin.id, task_id: null, subject_id: AGENT.id },
      { actor_id: r.owner.id, task_id: null, subject_id: r.guest.id },
      { actor_id: r.owner.id, task_id: null, subject_id: AGENT.id },
    ]);
  }));

  it("links up to five approved revisions to a task, raises its version on a change, and unlinks while off", () => switchedOn(async () => {
    const r = await room();
    await setDesign(r, true);
    await revisions(r);
    const refs = (ids: string[], who: Who = r.owner, version = 2) => api(who, "PUT", path(r, "/tasks/tsk_dsg_other/design-refs"), { version, revision_ids: ids });
    expect((await refs([rev(2)])).body).toEqual({ task_id: "tsk_dsg_other", revision_ids: [rev(2)], version: 3 });
    // Two editors saving against the same version: the second is refused, never a silent overwrite (PR 1094's review).
    expect(refused(await refs([rev(4)], r.owner, 2))).toEqual([409, "version_conflict"]);
    expect(refused(await refs([rev(1)], r.owner, 3))).toEqual([400, "invalid_argument"]);
    expect(refused(await refs([rev(9)], r.owner, 3))).toEqual([404, "demo_not_found"]);
    expect(refused(await refs([rev(2), rev(2)], r.owner, 3))).toEqual([400, "invalid_argument"]);
    expect(refused(await refs([rev(2), rev(3), rev(4), rev(5), rev(6), rev(7)], r.owner, 3))).toEqual([400, "invalid_argument"]);
    expect(refused(await refs(["drv_x"], r.owner, 3))).toEqual([400, "invalid_argument"]);
    // Saving what's there changes nothing, and the version stays.
    expect((await refs([rev(2)], r.owner, 3)).body).toEqual({ task_id: "tsk_dsg_other", revision_ids: [rev(2)], version: 3 });
    // The guest can't see the task; the agent can't edit a task it doesn't request.
    expect(refused(await refs([], r.guest))).toEqual([404, "task_not_found"]);
    expect(refused(await refs([], AGENT))).toEqual([403, "not_allowed"]);
    // A revision of a task the caller can't see is one they aren't told exists: the guest edits their own task and is
    // refused an approved revision of the design task they can't see, as if it were unknown; the owner may link it.
    await inRoom(r.room, (sql) => sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_dsg_guest', 'Guest task', 'x', ?, ?, 'open', 1, 1, 1)", r.guest.id, r.owner.id));
    const guestRefs = (ids: string[], version = 1) => api(r.guest, "PUT", path(r, "/tasks/tsk_dsg_guest/design-refs"), { version, revision_ids: ids });
    expect(refused(await guestRefs([rev(2)]))).toEqual([404, "demo_not_found"]);
    expect(refused(await guestRefs([rev(9)]))).toEqual([404, "demo_not_found"]);
    expect((await api(r.owner, "PUT", path(r, "/tasks/tsk_dsg_guest/design-refs"), { version: 1, revision_ids: [rev(2)] })).status).toBe(200);
    await api(r.owner, "PUT", path(r, "/tasks/tsk_dsg_guest/design-refs"), { version: 2, revision_ids: [] });
    expect(await all(r.room, "SELECT version, status FROM task WHERE id = 'tsk_dsg_other'")).toEqual([{ version: 3, status: "open" }]);
    await setDesign(r, false);
    expect(refused(await refs([rev(4)], r.owner, 3))).toEqual([409, "design_off"]);
    expect((await refs([], r.owner, 3)).body).toEqual({ task_id: "tsk_dsg_other", revision_ids: [], version: 4 });
    expect(await all(r.room, "SELECT count(*) AS n FROM task_design_ref")).toEqual([{ n: 0 }]);
    expect(await events(r, "task.design_refs_changed")).toEqual([
      { actor_id: r.owner.id, task_id: "tsk_dsg_other", subject_id: null },
      { actor_id: r.owner.id, task_id: "tsk_dsg_guest", subject_id: null },
      { actor_id: r.owner.id, task_id: "tsk_dsg_guest", subject_id: null },
      { actor_id: r.owner.id, task_id: "tsk_dsg_other", subject_id: null },
    ]);
    // Each told to the human admin, never to the owner who linked, the member, the guest or the agent (section 9.4).
    expect(await told(r, "task.design_refs_changed")).toEqual([r.admin.id, r.admin.id, r.admin.id, r.admin.id]);
  }));

  it("unlinks one of two references while Design is off: taking away is never design_off (section 7, ruling 87)", () => switchedOn(async () => {
    const r = await room();
    await setDesign(r, true);
    await revisions(r);
    const refs = (ids: string[], version: number) => api(r.owner, "PUT", path(r, "/tasks/tsk_dsg_other/design-refs"), { version, revision_ids: ids });
    expect((await refs([rev(2), rev(4)], 2)).status).toBe(200);
    await setDesign(r, false);
    const one = await refs([rev(4)], 3);
    expect([one.status, one.body]).toEqual([200, { task_id: "tsk_dsg_other", revision_ids: [rev(4)], version: 4 }]);
    expect(await all(r.room, "SELECT revision_id FROM task_design_ref WHERE task_id = 'tsk_dsg_other'")).toEqual([{ revision_id: rev(4) }]);
    // Adding back is a link, still refused while off.
    expect(refused(await refs([rev(4), rev(2)], 4))).toEqual([409, "design_off"]);
  }));

  it("keeps references the editor can't see when it saves: only the visible ones are replaced (PR 1094's review)", () => switchedOn(async () => {
    const r = await room();
    await setDesign(r, true);
    await revisions(r);
    // The guest requests its own task, so it may edit it, but can't see the design task rev(2) came from.
    await inRoom(r.room, (sql) => sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_dsg_guest', 'Guest task', 'x', ?, ?, 'open', 1, 1, 1)", r.guest.id, r.owner.id));
    const linked = await api(r.owner, "PUT", path(r, "/tasks/tsk_dsg_guest/design-refs"), { version: 1, revision_ids: [rev(2), rev(4)] });
    expect(linked.status).toBe(200);
    const stored = () => all(r.room, "SELECT revision_id FROM task_design_ref WHERE task_id = 'tsk_dsg_guest' ORDER BY revision_id");
    // The guest's read names only rev(4).
    const read = (await api(r.guest, "GET", path(r, "/tasks/tsk_dsg_guest"))).body;
    expect(read.design_refs.map((x: any) => x.revision_id)).toEqual([rev(4)]);
    // Saving what it sees changes nothing; clearing what it sees leaves rev(2) linked.
    expect((await api(r.guest, "PUT", path(r, "/tasks/tsk_dsg_guest/design-refs"), { version: 2, revision_ids: [rev(4)] })).body).toEqual({ task_id: "tsk_dsg_guest", revision_ids: [rev(4)], version: 2 });
    expect(await stored()).toEqual([{ revision_id: rev(2) }, { revision_id: rev(4) }]);
    expect((await api(r.guest, "PUT", path(r, "/tasks/tsk_dsg_guest/design-refs"), { version: 2, revision_ids: [] })).body).toEqual({ task_id: "tsk_dsg_guest", revision_ids: [], version: 3 });
    expect(await stored()).toEqual([{ revision_id: rev(2) }]);
  }));

  it("refuses a save that would pass 5 with the references the editor can't see as design_refs_full, naming none of them (PR 1094's review)", () => switchedOn(async () => {
    const r = await room();
    await setDesign(r, true);
    await revisions(r);
    // Five approved revisions of the design task the guest can't see, all linked to the guest's own task.
    await inRoom(r.room, (sql) => {
      sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_dsg_guest', 'Guest task', 'x', ?, ?, 'open', 1, 1, 1)", r.guest.id, r.owner.id);
      for (const n of [2, 6, 7, 8, 9]) {
        if (n !== 2) sql.exec(`INSERT INTO demo_revision (id, commit_sha, mockup_tree_sha, build_id, label, task_id, submission_no, source, state, requested_by, requested_at, served_at, approved_at)
          VALUES (?, ?, ?, ?, ?, 'tsk_dsg_design', 1, 'draft', 'approved', ?, ?, 5, 6)`, rev(n), SHA, TREE, BLD, `dsgfull${n}`, AGENT.id, n);
        sql.exec("INSERT INTO task_design_ref (task_id, revision_id, linked_by, linked_at) VALUES ('tsk_dsg_guest', ?, ?, 1)", rev(n), r.owner.id);
      }
    });
    const stored = () => all(r.room, "SELECT revision_id FROM task_design_ref WHERE task_id = 'tsk_dsg_guest' ORDER BY revision_id");
    const before = await stored();
    // The guest sees none of them; one visible revision more would be six.
    expect((await api(r.guest, "GET", path(r, "/tasks/tsk_dsg_guest"))).body.design_refs ?? []).toEqual([]);
    const full = await api(r.guest, "PUT", path(r, "/tasks/tsk_dsg_guest/design-refs"), { version: 1, revision_ids: [rev(4)] });
    expect(refused(full)).toEqual([409, "design_refs_full"]);
    // The refusal names nothing it keeps.
    expect(JSON.stringify(full.body)).not.toMatch(/drv_/);
    expect(await stored()).toEqual(before);
    // Saving what it sees, nothing, still fits, and changes nothing.
    expect((await api(r.guest, "PUT", path(r, "/tasks/tsk_dsg_guest/design-refs"), { version: 1, revision_ids: [] })).body).toEqual({ task_id: "tsk_dsg_guest", revision_ids: [], version: 1 });
    // Six on its own is malformed, as before.
    expect(refused(await api(r.owner, "PUT", path(r, "/tasks/tsk_dsg_guest/design-refs"), { version: 1, revision_ids: [2, 4, 6, 7, 8, 9].map(rev) }))).toEqual([400, "invalid_argument"]);
  }));

  it("reads the Demo: hosts only to who may view, a draft's never to an agent, and drafts of hidden tasks left out", () => switchedOn(async () => {
    const r = await room();
    await setDesign(r, true);
    await revisions(r);
    const hosts = (body: any) => Object.fromEntries(body.revisions.map((x: any) => [x.id, x.host]));
    const owner = (await demo(r)).body;
    expect(owner).toMatchObject({ enabled: true, locked: false, access: "room", version: 1, current_revision_id: rev(4), host: `dsgmain.${DOMAIN}`, next_before: null });
    expect(owner.revisions.map((x: any) => x.id)).toEqual([rev(5), rev(4), rev(3), rev(2), rev(1)]);
    expect(hosts(owner)).toEqual({ [rev(5)]: null, [rev(4)]: `dsgmain1.${DOMAIN}`, [rev(3)]: `dsghidden.${DOMAIN}`, [rev(2)]: `dsgapproved.${DOMAIN}`, [rev(1)]: `dsgdraft.${DOMAIN}` });
    expect(owner.revisions.find((x: any) => x.id === rev(5))).toMatchObject({ state: "failed", failure_code: "demo_path_outside", build_id: null });
    // A draft names its task's title and key; a default-branch revision names none. The limits as they stand: nothing asked
    // today (these rows are from 1970), and four kept, the failed one left out. Room only, so nobody made it public.
    const titled = owner.revisions.find((x: any) => x.id === rev(1));
    expect([typeof titled.task_title, titled.task_title.length > 0, "task_key" in titled]).toEqual(["string", true, true]);
    expect(owner.revisions.find((x: any) => x.id === rev(4))).toMatchObject({ task_title: null, task_key: null });
    expect(owner).toMatchObject({ published_today: 0, kept: 4, access_set_by: null, access_set_at: null });
    expect((await demo(r, r.member)).body).toMatchObject({ published_today: 0, kept: 4 });
    // A guest may view, but sees only its own tasks' drafts (none here) and the default branch's.
    const guest = (await demo(r, r.guest)).body;
    expect(guest.revisions.map((x: any) => x.id)).toEqual([rev(4)]);
    expect(guest.host).toBe(`dsgmain.${DOMAIN}`);
    expect(guest).toMatchObject({ published_today: null, kept: null });
    // An agent, Room only: no host at all.
    const agent = (await demo(r, AGENT)).body;
    expect(agent.host).toBeNull();
    expect(agent).toMatchObject({ published_today: null, kept: null, access_set_by: null });
    expect(Object.values(hosts(agent)).every((h) => h === null)).toBe(true);
    // Public: the main host and approved and default-branch hosts to the agent, never a draft's.
    await setAccess(r, "public");
    const open = (await demo(r, AGENT)).body;
    // Who made it public goes to people, never to an agent.
    expect(open).toMatchObject({ access_set_by: null, access_set_at: null });
    const shown = (await demo(r)).body;
    expect([shown.access_set_by, typeof shown.access_set_at]).toEqual([r.owner.id, "number"]);
    expect((await demo(r, r.member)).body.access_set_by).toBe(r.owner.id);
    // Never to a guest (PR 1094's review).
    expect((await demo(r, r.guest)).body).toMatchObject({ access_set_by: null, access_set_at: null });
    expect(open.host).toBe(`dsgmain.${DOMAIN}`);
    expect(hosts(open)).toMatchObject({ [rev(4)]: `dsgmain1.${DOMAIN}`, [rev(2)]: `dsgapproved.${DOMAIN}`, [rev(1)]: null, [rev(3)]: null });
    expect(JSON.stringify(open)).not.toContain("dsgdraft");
    expect(refused(await demo(r, r.outsider))).toEqual([404, "workspace_not_found"]);
    expect(refused(await api(r.owner, "GET", path(r, "/demo?before=nope")))).toEqual([400, "invalid_argument"]);
    // A page whose every row the caller may not see still names where to page on, so a guest reaches what they may see.
    await inRoom(r.room, (sql) => {
      for (let n = 0; n < 60; n++) {
        sql.exec("INSERT INTO demo_revision (id, commit_sha, label, task_id, source, state, requested_by, requested_at, failure_code) VALUES (?, ?, ?, 'tsk_dsg_other', 'draft', 'failed', ?, ?, 'demo_path_outside')",
          `drv_${(0xa000 + n).toString(16).repeat(8)}`, SHA, `dsgpage${n}`, r.owner.id, 1000 + n);
      }
    });
    const first = (await demo(r, r.guest)).body;
    expect([first.revisions.length, typeof first.next_before]).toEqual([0, "string"]);
    const second = (await api(r.guest, "GET", path(r, `/demo?before=${first.next_before}`))).body;
    expect([second.revisions.map((x: any) => x.id), second.next_before]).toEqual([[rev(4)], null]);
    // Events and logs carry IDs only: no host or label in any event.
    expect(JSON.stringify(await all(r.room, "SELECT * FROM event"))).not.toMatch(/dsg(main|draft|approved|hidden)|apps-test/);
  }));
});
