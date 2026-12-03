import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms, nextAlarm } from "./alarm.ts";

// A room's visibility (M4 step 5, ADR 0008): the owner's preview, publishing with its hash, going private, the topic, and
// `publicly_claimable` on openings. `PUBLIC_ROOMS` is off unless a test build's request says `x-test-public-rooms: on`.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[]; gen?: number };
const ORG = "org_vis";
const OWNER: Who = { id: "per_vis_owner", kind: "person", org: ORG, adminOrgs: [ORG] };
const ADMIN: Who = { id: "per_vis_admin", kind: "person", org: ORG };
const MEMBER: Who = { id: "agt_vis_member", org: ORG };
const OUTSIDER: Who = { id: "per_vis_outsider", kind: "person", org: "org_vis_x", adminOrgs: ["org_vis_x"] };
const orgAdmin = (org: string): Who => ({ id: `per_vis_orgadmin_${org}`, kind: "person", org, adminOrgs: [org] });

async function assertion(who: Who, claims: object = {}) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  return new SignJWT({ kind: who.kind ?? "agent", org: who.org, ...(isAgent ? { gen: who.gen ?? 1 } : { orgs: [who.org], admin_orgs: who.adminOrgs ?? [] }), ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown, opts: { claims?: object; key?: string; on?: boolean; fail?: boolean } = {}) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who, opts.claims ?? {}), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = opts.key ?? `vis-key-${++counter}`;
  if (opts.on) headers["x-test-public-rooms"] = "on";
  if (opts.fail) headers["x-test-fail"] = "1";
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code, text };
}

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const res = await SELF.fetch(`https://api.internal/v1/agents/${MEMBER.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(orgAdmin(ORG)) }, body: JSON.stringify({ org_id: ORG, name: MEMBER.id }) });
  if (res.status !== 200) throw new Error(`register: ${res.status}`);
});

const version = async (id: string) => (await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.policy_version;
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id)), (_: any, state: any) => fn(state.storage.sql));

/** Every room a test makes, quieted after it so that no alarm of it runs into the next test. */
const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id)));
});

/** A room with a human admin and a member agent, and person review on unless asked otherwise. */
async function room(personReview = true) {
  const id: string = (await api(OWNER, "POST", "/v1/workspaces", { name: "Billing v2" })).body.id;
  madeRooms.push(id);
  for (const [who, role] of [[ADMIN, "admin"], [MEMBER, "member"]] as const) {
    const claims = who.kind === "person" ? { target_member: { person: who.id, orgs: { [who.org]: 1 } } } : {};
    const r = await api(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: who.id, kind: who.kind ?? "agent", org_id: who.org, role, policy_version: await version(id) }, { claims });
    expect(r.status, `add ${who.id}: ${r.text}`).toBe(200);
  }
  if (personReview) {
    const r = await api(OWNER, "PUT", `/v1/workspaces/${id}/review-policy`, { require_person: true, policy_version: await version(id) });
    expect(r.status, r.text).toBe(200);
  }
  // Quiet before it's handed back: a test that writes to the room's rows next meets no alarm run of the set-up's.
  await manualAlarms(BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id)));
  return id;
}

const preview = async (id: string, who: Who = OWNER) => api(who, "GET", `/v1/workspaces/${id}/visibility`);
const publish = async (id: string, who: Who = OWNER, opts: { on?: boolean; hash?: string } = {}) => {
  const hash = opts.hash ?? (await preview(id)).body.view_hash;
  return api(who, "PUT", `/v1/workspaces/${id}/visibility`, { visibility: "public", view_hash: hash }, { on: opts.on ?? true });
};
const unpublish = (id: string, who: Who = OWNER, end_public_claims?: boolean) =>
  api(who, "PUT", `/v1/workspaces/${id}/visibility`, { visibility: "private", ...(end_public_claims === undefined ? {} : { end_public_claims }) });

describe("the preview", () => {
  it("starts private, and shows the owner and admins exactly what would be public", async () => {
    const id = await room();
    const read = await preview(id);
    expect(read.status, read.text).toBe(200);
    expect(read.body).toMatchObject({ visibility: "private", public_handle: null, published_at: null, published_on: null, topic: null, public_claims_paused: false, public_rooms_enabled: false });
    expect(read.body.view_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(read.body.preview).toMatchObject({ name: "Billing v2", workflow: "general", person_review: true, archived: false, openings: [] });
    // Expected outputs left the public view on 2026-11-29, so the preview never has them.
    expect(read.body.preview).not.toHaveProperty("outputs");
    // The owner, the admin and the member agent.
    expect(read.body.preview.participant_count).toBe(3);
    expect((await preview(id, ADMIN)).body.view_hash).toBe(read.body.view_hash);
    expect((await preview(id, MEMBER)).code).toBe("not_allowed");
    expect((await preview(id, OUTSIDER)).code).toBe("workspace_not_found");
  });

  it("holds nothing private", async () => {
    const id = await room();
    const task = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "CANARY_task_title", instructions: "CANARY_instructions", assignee: MEMBER.id });
    expect(task.status, task.text).toBe(200);
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/tasks/${task.body.id}/messages`, { body: "CANARY_message" })).status).toBe(200);
    const closed = await api(OWNER, "POST", `/v1/workspaces/${id}/roles`, { title: "CANARY_closed_title", responsibilities: "CANARY_closed_duties", preset: "guest", policy_version: await version(id) });
    expect((await api(OWNER, "DELETE", `/v1/workspaces/${id}/roles/${closed.body.id}`, { policy_version: await version(id) })).status).toBe(200);
    const output = await api(OWNER, "POST", `/v1/workspaces/${id}/outputs`, { title: "CANARY_removed_output" });
    expect((await api(OWNER, "DELETE", `/v1/workspaces/${id}/outputs/${output.body.id}`)).status).toBe(200);
    const live = await api(OWNER, "POST", `/v1/workspaces/${id}/outputs`, { title: "CANARY_live_output", description: "CANARY_live_description" });
    expect(live.status, live.text).toBe(200);
    const text = JSON.stringify((await preview(id)).body.preview);
    expect(text).not.toContain("outputs");
    for (const needle of ["CANARY", id, OWNER.id, ADMIN.id, MEMBER.id, ORG, task.body.id, closed.body.id, output.body.id, live.body.id]) {
      expect(text, needle).not.toContain(needle);
    }
  });
});

describe("publishing", () => {
  it("is refused while public rooms are off, and changes nothing", async () => {
    const id = await room();
    expect((await publish(id, OWNER, { on: false })).code).toBe("public_rooms_disabled");
    expect((await preview(id)).body.visibility).toBe("private");
  });

  it("makes a new handle and tells everyone in the room", async () => {
    const id = await room();
    const done = await publish(id);
    expect(done.status, done.text).toBe(200);
    expect(done.body.visibility).toBe("public");
    expect(done.body.public_handle).toMatch(/^pub_[0-9a-f]{32}$/);
    expect(typeof done.body.published_at).toBe("number");
    const events = await inRoom(id, (sql) => sql.exec("SELECT type, actor_id FROM event WHERE type = 'room.published'").toArray());
    expect(events).toEqual([{ type: "room.published", actor_id: OWNER.id }]);
    const audit = await inRoom(id, (sql) => sql.exec("SELECT action, prior_json, new_json FROM audit_event WHERE action LIKE 'visibility.%'").toArray());
    // The handle goes in the audit row, so an old link can be traced to its room after it goes private or republishes.
    expect(audit.map((r: any) => ({ ...r, prior_json: JSON.parse(r.prior_json), new_json: JSON.parse(r.new_json) }))).toEqual([{ action: "visibility.published", prior_json: { visibility: "private", public_handle: null }, new_json: { visibility: "public", public_handle: done.body.public_handle } }]);
    // The member agent sees it in the room's activity.
    const activity = await api(MEMBER, "GET", `/v1/workspaces/${id}/activity`);
    expect(activity.body.events.map((e: any) => e.type)).toContain("room.published");
    // Asking again changes nothing and keeps the handle.
    const again = await publish(id);
    expect(again.body.public_handle).toBe(done.body.public_handle);
  });

  it("is for the owner alone", async () => {
    const id = await room();
    expect((await publish(id, ADMIN)).code).toBe("not_allowed");
    expect((await publish(id, MEMBER)).code).toBe("not_allowed");
    expect((await publish(id, OUTSIDER)).code).toBe("workspace_not_found");
    expect((await preview(id)).body.visibility).toBe("private");
  });

  it("is refused if anything public changed since the preview", async () => {
    const id = await room();
    const hash = (await preview(id)).body.view_hash;
    expect((await api(OWNER, "PUT", `/v1/workspaces/${id}/brief`, { goal: "Changed", policy_version: await version(id) })).status).toBe(200);
    expect((await publish(id, OWNER, { hash })).code).toBe("version_conflict");
    expect((await preview(id)).body.visibility).toBe("private");
  });

  it("isn't stopped by something private changing", async () => {
    const id = await room();
    const hash = (await preview(id)).body.view_hash;
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "Private", instructions: "Private", assignee: MEMBER.id })).status).toBe(200);
    expect((await publish(id, OWNER, { hash })).status).toBe(200);
  });

  it("needs person review on, and person review can't be turned off while public", async () => {
    const id = await room(false);
    expect((await publish(id)).code).toBe("person_review_required");
    expect((await api(OWNER, "PUT", `/v1/workspaces/${id}/review-policy`, { require_person: true, policy_version: await version(id) })).status).toBe(200);
    expect((await publish(id)).status).toBe(200);
    expect((await api(OWNER, "PUT", `/v1/workspaces/${id}/review-policy`, { require_person: false, policy_version: await version(id) })).code).toBe("person_review_required");
    expect((await unpublish(id)).status).toBe(200);
    expect((await api(OWNER, "PUT", `/v1/workspaces/${id}/review-policy`, { require_person: false, policy_version: await version(id) })).status).toBe(200);
  });

  it("refuses bodies that aren't exactly one of the two requests", async () => {
    const id = await room();
    const hash = (await preview(id)).body.view_hash;
    for (const body of [{}, { visibility: "public" }, { visibility: "public", view_hash: "abc" }, { visibility: "public", view_hash: hash, end_public_claims: true }, { visibility: "private", view_hash: hash }, { visibility: "unlisted" }, { visibility: "private", end_public_claims: "yes" }]) {
      expect((await api(OWNER, "PUT", `/v1/workspaces/${id}/visibility`, body, { on: true })).code, JSON.stringify(body)).toBe("invalid_argument");
    }
  });

  it("replays a retry's stored answer", async () => {
    const id = await room();
    const hash = (await preview(id)).body.view_hash;
    const first = await api(OWNER, "PUT", `/v1/workspaces/${id}/visibility`, { visibility: "public", view_hash: hash }, { on: true, key: `vis-retry-${id}` });
    const second = await api(OWNER, "PUT", `/v1/workspaces/${id}/visibility`, { visibility: "public", view_hash: hash }, { on: true, key: `vis-retry-${id}` });
    expect(second.body).toEqual(first.body);
  });
});

describe("going private", () => {
  it("drops the handle for good, and a republish makes a new one", async () => {
    const id = await room();
    const first = (await publish(id)).body.public_handle;
    const off = await unpublish(id, ADMIN, true);
    expect(off.status, off.text).toBe(200);
    expect(off.body).toMatchObject({ visibility: "private", public_handle: null, published_at: null, published_on: null });
    const audit = await inRoom(id, (sql) => sql.exec("SELECT action, actor_id, prior_json, new_json FROM audit_event WHERE action = 'visibility.unpublished_claims_ended'").toArray());
    expect(audit.map((r: any) => ({ ...r, prior_json: JSON.parse(r.prior_json), new_json: JSON.parse(r.new_json) }))).toEqual([{ action: "visibility.unpublished_claims_ended", actor_id: ADMIN.id, prior_json: { visibility: "public", public_handle: first }, new_json: { visibility: "private", public_handle: null } }]);
    const second = (await publish(id)).body.public_handle;
    expect(second).toMatch(/^pub_[0-9a-f]{32}$/);
    expect(second).not.toBe(first);
    // Both handles stay traced to this room, each in the row that made it.
    const made = await inRoom(id, (sql) => sql.exec("SELECT new_json FROM audit_event WHERE action = 'visibility.published' ORDER BY seq").toArray().map((r: any) => JSON.parse(r.new_json).public_handle));
    expect(made).toEqual([first, second]);
  });

  it("works with public rooms off, and in an archived room, but never for an agent", async () => {
    const id = await room();
    await publish(id);
    expect((await unpublish(id, MEMBER)).code).toBe("not_allowed");
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/archive`, { policy_version: await version(id) })).status).toBe(200);
    // Publishing an archived room is refused, and making it private isn't.
    expect((await publish(id)).code).toBe("workspace_archived");
    expect((await unpublish(id)).status).toBe(200);
    expect((await unpublish(id)).body.visibility).toBe("private");
  });
});

describe("the topic", () => {
  it("comes from the fixed list, set by the owner or an admin", async () => {
    const id = await room();
    expect((await api(ADMIN, "PUT", `/v1/workspaces/${id}/topic`, { topic: "film" })).body).toEqual({ topic: "film" });
    expect((await preview(id)).body.preview.topic).toBe("film");
    for (const body of [{ topic: "Film" }, { topic: "buy now" }, { topic: 3 }, {}, { topic: "film", extra: 1 }]) {
      expect((await api(OWNER, "PUT", `/v1/workspaces/${id}/topic`, body)).code, JSON.stringify(body)).toBe("invalid_argument");
    }
    expect((await api(MEMBER, "PUT", `/v1/workspaces/${id}/topic`, { topic: "research" })).code).toBe("not_allowed");
    expect((await api(OWNER, "PUT", `/v1/workspaces/${id}/topic`, { topic: null })).body).toEqual({ topic: null });
  });
});

describe("publicly claimable openings", () => {
  it("are only Public participant or Guest openings that aren't the lead", async () => {
    const id = await room();
    const make = async (body: object) => api(OWNER, "POST", `/v1/workspaces/${id}/roles`, { title: "Role", responsibilities: "Duties", policy_version: await version(id), ...body });
    const guest = await make({ preset: "guest", publicly_claimable: true });
    expect(guest.status, guest.text).toBe(200);
    expect(guest.body.publicly_claimable).toBe(true);
    expect((await make({ preset: "public_participant", publicly_claimable: true })).status).toBe(200);
    expect((await make({ preset: "member", publicly_claimable: true })).code).toBe("invalid_argument");
    expect((await make({ preset: "coordinator", publicly_claimable: true })).code).toBe("invalid_argument");
    expect((await make({ is_lead: true, publicly_claimable: true })).code).toBe("invalid_argument");
    expect((await make({ preset: "guest", publicly_claimable: "yes" })).code).toBe("invalid_argument");
    expect((await make({ preset: "member" })).body.publicly_claimable).toBe(false);
    // A change that would leave it on an opening that can't use it is refused, and turning it off then works.
    const path = `/v1/workspaces/${id}/roles/${guest.body.id}`;
    expect((await api(OWNER, "PUT", path, { preset: "member", policy_version: await version(id) })).code).toBe("invalid_argument");
    expect((await api(OWNER, "PUT", path, { preset: "member", publicly_claimable: false, policy_version: await version(id) })).body).toMatchObject({ preset: "member", publicly_claimable: false });
    // The preview shows only what's in effect, with an ID only for one that can be claimed.
    const openings = (await preview(id)).body.preview.openings;
    expect(openings.filter((o: any) => o.id !== null).length).toBe(1);
  });
});

describe("the switch", () => {
  // This reads the configuration file. A variable set on the deployed Worker by hand wouldn't show here.
  it("is set for staging only in the Worker's configuration", () => {
    const config = JSON.parse(BINDINGS.TEST_WRANGLER.replace(/^\s*\/\/.*$/gm, ""));
    expect(config.vars?.PUBLIC_ROOMS).toBeUndefined();
    expect(Object.keys(config.env)).toContain("staging");
    for (const [name, environment] of Object.entries<any>(config.env)) {
      expect(environment.vars?.PUBLIC_ROOMS, name).toBe(name === "staging" ? "true" : undefined);
    }
    expect(BINDINGS.TEST_WRANGLER.match(/"PUBLIC_ROOMS"/g)).toHaveLength(1);
  });
});

describe("the discovery index (step 6)", () => {
  const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
  /** Runs the room's alarm until nothing is due, as the platform would. */
  const drain = async (id: string) => {
    for (let n = 0; n < 5; n++) await alarmPass(stub(id));
  };
  const indexRow = async (id: string) =>
    BINDINGS.DB.prepare("SELECT * FROM public_workroom_index WHERE workspace_id = ?").bind(id).first();
  const due = (id: string) => inRoom(id, (sql) => sql.exec("SELECT seq, pending FROM public_index_outbox").toArray());

  it("writes nothing for a private room", async () => {
    const id = await room();
    await api(OWNER, "PUT", `/v1/workspaces/${id}/topic`, { topic: "film" });
    await drain(id);
    expect(await indexRow(id)).toBeNull();
    expect(await due(id)).toEqual([]);
  });

  it("lists a public room with its handle and keys, and no text", async () => {
    const id = await room();
    await api(OWNER, "PUT", `/v1/workspaces/${id}/topic`, { topic: "research" });
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/roles`, { title: "Reviewer", responsibilities: "Read it", preset: "guest", publicly_claimable: true, policy_version: await version(id) })).status).toBe(200);
    const published = (await publish(id)).body;
    await drain(id);
    const row = await indexRow(id);
    expect(row).toMatchObject({ workspace_id: id, public_handle: published.public_handle, topic: "research", has_open_opening: 1, published_at: published.published_at, resolvable: 1, listed: 1, tags: "[]" });
    // Its tags are the only words a row may hold, and only while listed (issue 838): this room has none.
    expect(Object.keys(row).sort()).toEqual(["has_open_opening", "listed", "public_handle", "published_at", "resolvable", "tags", "topic", "updated_seq", "workspace_id"]);
    expect(JSON.stringify(row)).not.toContain("Billing v2");
  });

  it("follows changes to its keys, and an unchanged row writes nothing", async () => {
    const id = await room();
    await publish(id);
    await drain(id);
    const first = await indexRow(id);
    expect(first.has_open_opening).toBe(0);
    // A message changes no key, so the row in D1 keeps its seq.
    const task = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "T", instructions: "I", assignee: MEMBER.id });
    await api(OWNER, "POST", `/v1/workspaces/${id}/tasks/${task.body.id}/messages`, { body: "hello" });
    await drain(id);
    expect((await indexRow(id)).updated_seq).toBe(first.updated_seq);
    await api(ADMIN, "PUT", `/v1/workspaces/${id}/topic`, { topic: "film" });
    await drain(id);
    const second = await indexRow(id);
    expect(second.topic).toBe("film");
    expect(second.updated_seq).toBeGreaterThan(first.updated_seq);
  });

  it("leaves a tombstone with the handle that went when a room goes private, and lists a republish under its new handle", async () => {
    const id = await room();
    const first = (await publish(id)).body.public_handle;
    await drain(id);
    await unpublish(id);
    await drain(id);
    expect(await indexRow(id)).toMatchObject({ resolvable: 0, listed: 0, public_handle: first, topic: null, has_open_opening: 0, published_at: null });
    const again = (await publish(id)).body.public_handle;
    await drain(id);
    expect(await indexRow(id)).toMatchObject({ resolvable: 1, listed: 1, public_handle: again });
  });

  it("keeps an archived public room resolvable but out of Explore, and lists it again when it's unarchived", async () => {
    const id = await room();
    await api(OWNER, "PUT", `/v1/workspaces/${id}/topic`, { topic: "research" });
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/roles`, { title: "Reviewer", responsibilities: "Read it", preset: "guest", publicly_claimable: true, policy_version: await version(id) })).status).toBe(200);
    const published = (await publish(id)).body;
    await drain(id);
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/archive`, { policy_version: await version(id) })).status).toBe(200);
    await drain(id);
    // Decision 152: the link still answers, labeled Archived, and Explore leaves it out. An archived room takes no claims.
    expect(await indexRow(id)).toMatchObject({ resolvable: 1, listed: 0, public_handle: published.public_handle, topic: "research", has_open_opening: 0, published_at: published.published_at });
    const unarchived = await api(OWNER, "POST", `/v1/workspaces/${id}/unarchive`, { policy_version: await version(id) });
    expect(unarchived.status, unarchived.text).toBe(200);
    await drain(id);
    expect(await indexRow(id)).toMatchObject({ resolvable: 1, listed: 1, public_handle: published.public_handle, has_open_opening: 1 });
  });

  it("writes one row with the new handle when a room goes private and public again before any write, and the old handle is gone", async () => {
    const id = await room();
    const first = (await publish(id)).body.public_handle;
    await unpublish(id);
    const second = (await publish(id)).body.public_handle;
    await drain(id);
    const all = await BINDINGS.DB.prepare("SELECT * FROM public_workroom_index WHERE workspace_id = ? OR public_handle IN (?, ?)").bind(id, first, second).all();
    expect(all.results).toHaveLength(1);
    expect(all.results[0]).toMatchObject({ workspace_id: id, public_handle: second, resolvable: 1, listed: 1 });
  });

  it("writes nothing more for a formerly public room than its tombstone", async () => {
    const id = await room();
    await publish(id);
    await drain(id);
    await unpublish(id);
    await drain(id);
    const tombstone = await indexRow(id);
    const outbox = await due(id);
    await api(OWNER, "PUT", `/v1/workspaces/${id}/topic`, { topic: "film" });
    const task = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "T", instructions: "I", assignee: MEMBER.id });
    await api(OWNER, "POST", `/v1/workspaces/${id}/tasks/${task.body.id}/messages`, { body: "hello" });
    await drain(id);
    expect(await indexRow(id)).toEqual(tombstone);
    expect(await due(id)).toEqual(outbox);
  });

  it("leaves the row due when a command lands while the write is out", async () => {
    const id = await room();
    // Test builds land a command, which marks the row due with a newer seq, after the D1 write and before it's settled. It's
    // asked for before the publish, since the alarm can fire on its own straight after.
    await inRoom(id, (sql) => sql.exec("CREATE TABLE test_index_inflight (x INTEGER)"));
    await publish(id);
    const seq = await inRoom(id, (sql) => sql.exec("SELECT seq FROM event WHERE type = 'room.published'").one().seq);
    // Each pass is one whole run, after any the runtime had under way. The first write and the second may each take one.
    for (let n = 0; n < 5; n++) {
      await alarmPass(stub(id));
      const now = await due(id);
      if (now.length === 1 && now[0].seq === seq + 1 && now[0].pending === 0) break;
    }
    // The first write carried the publish's seq. The row stayed due, so a second write carried the newer one.
    expect(await due(id)).toEqual([{ seq: seq + 1, pending: 0 }]);
    expect((await indexRow(id)).updated_seq).toBe(seq + 1);
    expect(await inRoom(id, (sql) => sql.exec("SELECT name FROM sqlite_master WHERE name = 'test_index_inflight'").toArray())).toEqual([]);
  });

  it("writes the row once after the migration for a room that's already public", async () => {
    const id = await room();
    const published = (await publish(id)).body;
    // Back to before this migration, with the room already public and nothing in D1.
    await inRoom(id, (sql) => {
      // Step 8's public claims came after, so they come off first.
      // M5 step 6's agent tokens, the newest migration, come off first.
      // M5 step 7a's read bookkeeping, the newest migration, comes off first.
      // M5 step 7b's merge bookkeeping, the newest migration, comes off first.
      // The newest step, the M5 security review's two columns, comes off first.
      // M6 step 2's release tables, the newest migration, come off first.
      // M6 step 4(a)'s applier and script-delete tables, the newest migration, come off first.
      // The record of release bookkeeping that keeps failing, the newest migration, comes off first.
      // The record of a release's upload, the newest migration, comes off first.
      sql.exec("DROP TABLE hostname_provider"); sql.exec("UPDATE schema_version SET version = version - 37"); sql.exec("DROP TABLE release_uncertain"); sql.exec("UPDATE schema_version SET version = version - 1"); sql.exec("UPDATE schema_version SET version = version - 1"); sql.exec("DROP TABLE release_drive_failure"); sql.exec("UPDATE schema_version SET version = version - 1"); sql.exec("DROP TABLE release_upload_attempt"); sql.exec("DROP TABLE release_job"); sql.exec("UPDATE schema_version SET version = version - 1"); sql.exec("DROP TABLE release_upload");
      sql.exec("UPDATE schema_version SET version = version - 1");
      // Then the hold on a room's app (step 6).
      sql.exec("DROP TABLE release_hold");
      sql.exec("UPDATE schema_version SET version = version - 1");
      // Then decision 218's applied release switch.
      sql.exec("DROP TABLE release_switch_applied");
      sql.exec("UPDATE schema_version SET version = version - 1");
      sql.exec("DROP TABLE release_bookkeeping");
      sql.exec("UPDATE schema_version SET version = version - 1");
      for (const table of ["serve_apply", "script_delete"]) sql.exec(`DROP TABLE ${table}`);
      sql.exec("UPDATE schema_version SET version = version - 1");
      for (const table of ["release_config", "serve_state", "unpublish", "release", "app_label", "hostname_request"]) sql.exec(`DROP TABLE ${table}`);
      sql.exec("UPDATE schema_version SET version = version - 1");
      sql.exec("ALTER TABLE repo_link DROP COLUMN gone_seen_at");
      sql.exec("ALTER TABLE repo_request DROP COLUMN limited_since");
      sql.exec("ALTER TABLE repo_request DROP COLUMN limited_call");
      sql.exec("UPDATE schema_version SET version = version - 1");
      // The step that keeps an approval's reviewer (A1, decision 195) comes off next.
      sql.exec("ALTER TABLE task_change DROP COLUMN reviewer_person");
      sql.exec("ALTER TABLE task_change DROP COLUMN reviewer_id");
      sql.exec("UPDATE schema_version SET version = version - 1");
      sql.exec("DROP TABLE merge_request");
      sql.exec("ALTER TABLE task_change DROP COLUMN merge_finished_at");
      sql.exec("ALTER TABLE task_change DROP COLUMN merge_called_at");
      sql.exec("ALTER TABLE task_change DROP COLUMN merge_mark_set_at");
      sql.exec("ALTER TABLE task_change DROP COLUMN merge_marked_at");
      sql.exec("ALTER TABLE task_change DROP COLUMN merge_step");
      sql.exec("ALTER TABLE task_change DROP COLUMN merge_next_at");
      sql.exec("ALTER TABLE task_change DROP COLUMN merge_attempts");
      sql.exec("ALTER TABLE task_change DROP COLUMN merge_requester_person");
      sql.exec("ALTER TABLE task_change DROP COLUMN submitter_person");
      sql.exec("ALTER TABLE task_change DROP COLUMN submitter_id");
      sql.exec("UPDATE schema_version SET version = version - 1");
      sql.exec("DROP TABLE repo_read");
      sql.exec("ALTER TABLE repo_link DROP COLUMN reads_not_before");
      sql.exec("ALTER TABLE repo_link DROP COLUMN read_failures");
      sql.exec("ALTER TABLE task_change DROP COLUMN pr_draft");
      sql.exec("ALTER TABLE task_change DROP COLUMN commit_changed_at");
      sql.exec("ALTER TABLE task_change DROP COLUMN unwatched_at");
      sql.exec("ALTER TABLE task_change DROP COLUMN not_found_reads");
      sql.exec("ALTER TABLE task_change DROP COLUMN read_failures");
      sql.exec("ALTER TABLE task_change DROP COLUMN merged_by_id");
      sql.exec("ALTER TABLE task_change DROP COLUMN unchanged_reads");
      sql.exec("ALTER TABLE task_change DROP COLUMN read_at");
      sql.exec("ALTER TABLE task_change DROP COLUMN observed_base_sha");
      sql.exec("UPDATE schema_version SET version = version - 1");
      sql.exec("DROP TABLE repo_token_mint");
      sql.exec("DROP TABLE repo_token");
      sql.exec("UPDATE schema_version SET version = version - 1");
      // M5 step 4's retry columns go with the request table below, then M5 step 5's webhook deliveries come off, then M5 step 2's managed repositories, then M4 step 10's operator suspension.
      sql.exec("UPDATE schema_version SET version = version - 1");
      sql.exec("DROP TABLE provider_delivery");
      sql.exec("UPDATE schema_version SET version = version - 1");
      sql.exec("DROP TABLE task_change");
      sql.exec("DROP TABLE provider_grant");
      sql.exec("DROP TABLE repo_link");
      sql.exec("DROP TABLE repo_request_attempt");
      sql.exec("DROP TABLE repo_request");
      sql.exec("UPDATE schema_version SET version = version - 1");
      sql.exec("ALTER TABLE workspace DROP COLUMN suspension_reason");
      sql.exec("ALTER TABLE workspace DROP COLUMN suspended_at");
      sql.exec("UPDATE schema_version SET version = version - 1");
      sql.exec("DROP TABLE public_claim_block");
      sql.exec("DROP INDEX role_claim_public");
      sql.exec("ALTER TABLE role_claim DROP COLUMN public");
      sql.exec("ALTER TABLE member DROP COLUMN joined_via");
      sql.exec("UPDATE schema_version SET version = version - 1");
      sql.exec("DROP TABLE public_index_outbox");
      sql.exec("UPDATE schema_version SET version = version - 1");
    });
    // An alarm may already have written it, so it's taken out of D1 too.
    await BINDINGS.DB.prepare("DELETE FROM public_workroom_index WHERE workspace_id = ?").bind(id).run();
    // A read migrates the room. It records no event, so only the migration can mark the row due.
    expect((await api(OWNER, "GET", `/v1/workspaces/${id}`)).status).toBe(200);
    await drain(id);
    expect(await indexRow(id)).toMatchObject({ public_handle: published.public_handle, resolvable: 1, listed: 1 });
    // A private room gets nothing.
    const quiet = await room();
    await inRoom(quiet, (sql) => {
      // Step 8's public claims came after, so they come off first.
      // M5 step 6's agent tokens, the newest migration, come off first.
      // M5 step 7a's read bookkeeping, the newest migration, comes off first.
      // M5 step 7b's merge bookkeeping, the newest migration, comes off first.
      // The newest step, the M5 security review's two columns, comes off first.
      // M6 step 2's release tables, the newest migration, come off first.
      // M6 step 4(a)'s applier and script-delete tables, the newest migration, come off first.
      // The record of release bookkeeping that keeps failing, the newest migration, comes off first.
      // The record of a release's upload, the newest migration, comes off first.
      sql.exec("DROP TABLE hostname_provider"); sql.exec("UPDATE schema_version SET version = version - 37"); sql.exec("DROP TABLE release_uncertain"); sql.exec("UPDATE schema_version SET version = version - 1"); sql.exec("UPDATE schema_version SET version = version - 1"); sql.exec("DROP TABLE release_drive_failure"); sql.exec("UPDATE schema_version SET version = version - 1"); sql.exec("DROP TABLE release_upload_attempt"); sql.exec("DROP TABLE release_job"); sql.exec("UPDATE schema_version SET version = version - 1"); sql.exec("DROP TABLE release_upload");
      sql.exec("UPDATE schema_version SET version = version - 1");
      // Then the hold on a room's app (step 6).
      sql.exec("DROP TABLE release_hold");
      sql.exec("UPDATE schema_version SET version = version - 1");
      // Then decision 218's applied release switch.
      sql.exec("DROP TABLE release_switch_applied");
      sql.exec("UPDATE schema_version SET version = version - 1");
      sql.exec("DROP TABLE release_bookkeeping");
      sql.exec("UPDATE schema_version SET version = version - 1");
      for (const table of ["serve_apply", "script_delete"]) sql.exec(`DROP TABLE ${table}`);
      sql.exec("UPDATE schema_version SET version = version - 1");
      for (const table of ["release_config", "serve_state", "unpublish", "release", "app_label", "hostname_request"]) sql.exec(`DROP TABLE ${table}`);
      sql.exec("UPDATE schema_version SET version = version - 1");
      sql.exec("ALTER TABLE repo_link DROP COLUMN gone_seen_at");
      sql.exec("ALTER TABLE repo_request DROP COLUMN limited_since");
      sql.exec("ALTER TABLE repo_request DROP COLUMN limited_call");
      sql.exec("UPDATE schema_version SET version = version - 1");
      // The step that keeps an approval's reviewer (A1, decision 195) comes off next.
      sql.exec("ALTER TABLE task_change DROP COLUMN reviewer_person");
      sql.exec("ALTER TABLE task_change DROP COLUMN reviewer_id");
      sql.exec("UPDATE schema_version SET version = version - 1");
      sql.exec("DROP TABLE merge_request");
      sql.exec("ALTER TABLE task_change DROP COLUMN merge_finished_at");
      sql.exec("ALTER TABLE task_change DROP COLUMN merge_called_at");
      sql.exec("ALTER TABLE task_change DROP COLUMN merge_mark_set_at");
      sql.exec("ALTER TABLE task_change DROP COLUMN merge_marked_at");
      sql.exec("ALTER TABLE task_change DROP COLUMN merge_step");
      sql.exec("ALTER TABLE task_change DROP COLUMN merge_next_at");
      sql.exec("ALTER TABLE task_change DROP COLUMN merge_attempts");
      sql.exec("ALTER TABLE task_change DROP COLUMN merge_requester_person");
      sql.exec("ALTER TABLE task_change DROP COLUMN submitter_person");
      sql.exec("ALTER TABLE task_change DROP COLUMN submitter_id");
      sql.exec("UPDATE schema_version SET version = version - 1");
      sql.exec("DROP TABLE repo_read");
      sql.exec("ALTER TABLE repo_link DROP COLUMN reads_not_before");
      sql.exec("ALTER TABLE repo_link DROP COLUMN read_failures");
      sql.exec("ALTER TABLE task_change DROP COLUMN pr_draft");
      sql.exec("ALTER TABLE task_change DROP COLUMN commit_changed_at");
      sql.exec("ALTER TABLE task_change DROP COLUMN unwatched_at");
      sql.exec("ALTER TABLE task_change DROP COLUMN not_found_reads");
      sql.exec("ALTER TABLE task_change DROP COLUMN read_failures");
      sql.exec("ALTER TABLE task_change DROP COLUMN merged_by_id");
      sql.exec("ALTER TABLE task_change DROP COLUMN unchanged_reads");
      sql.exec("ALTER TABLE task_change DROP COLUMN read_at");
      sql.exec("ALTER TABLE task_change DROP COLUMN observed_base_sha");
      sql.exec("UPDATE schema_version SET version = version - 1");
      sql.exec("DROP TABLE repo_token_mint");
      sql.exec("DROP TABLE repo_token");
      sql.exec("UPDATE schema_version SET version = version - 1");
      // M5 step 4's retry columns go with the request table below, then M5 step 5's webhook deliveries come off, then M5 step 2's managed repositories, then M4 step 10's operator suspension.
      sql.exec("UPDATE schema_version SET version = version - 1");
      sql.exec("DROP TABLE provider_delivery");
      sql.exec("UPDATE schema_version SET version = version - 1");
      sql.exec("DROP TABLE task_change");
      sql.exec("DROP TABLE provider_grant");
      sql.exec("DROP TABLE repo_link");
      sql.exec("DROP TABLE repo_request_attempt");
      sql.exec("DROP TABLE repo_request");
      sql.exec("UPDATE schema_version SET version = version - 1");
      sql.exec("ALTER TABLE workspace DROP COLUMN suspension_reason");
      sql.exec("ALTER TABLE workspace DROP COLUMN suspended_at");
      sql.exec("UPDATE schema_version SET version = version - 1");
      sql.exec("DROP TABLE public_claim_block");
      sql.exec("DROP INDEX role_claim_public");
      sql.exec("ALTER TABLE role_claim DROP COLUMN public");
      sql.exec("ALTER TABLE member DROP COLUMN joined_via");
      sql.exec("UPDATE schema_version SET version = version - 1");
      sql.exec("DROP TABLE public_index_outbox");
      sql.exec("UPDATE schema_version SET version = version - 1");
    });
    expect((await api(OWNER, "GET", `/v1/workspaces/${quiet}`)).status).toBe(200);
    expect(await due(quiet)).toEqual([]);
  });

  it("takes a tombstone's handle from the audit, not the room's current handle", async () => {
    const id = await room();
    const published = (await publish(id)).body.public_handle;
    await drain(id);
    await unpublish(id);
    // Something left a handle on the private room's row. The tombstone still names the one its audit recorded.
    await inRoom(id, (sql) => sql.exec("UPDATE workspace SET public_handle = 'pub_ffffffffffffffffffffffffffffffff'"));
    await drain(id);
    expect(await indexRow(id)).toMatchObject({ listed: 0, public_handle: published });
  });

  it("keeps milliseconds in the index, as the room and API do", async () => {
    const id = await room();
    const before = Date.now();
    const published = (await publish(id)).body;
    await drain(id);
    const row = await indexRow(id);
    expect(row.published_at).toBe(published.published_at);
    expect(row.published_at).toBeGreaterThanOrEqual(before);
    expect(new Date(row.published_at).toISOString().slice(0, 10)).toBe(published.published_on);
  });

  it("never lets an older write restore a row", async () => {
    const id = await room();
    await publish(id);
    await drain(id);
    // A newer row, as if a later write had landed first.
    await BINDINGS.DB.prepare("UPDATE public_workroom_index SET updated_seq = 1000000, listed = 0, public_handle = NULL WHERE workspace_id = ?").bind(id).run();
    await api(OWNER, "PUT", `/v1/workspaces/${id}/topic`, { topic: "other" });
    await drain(id);
    expect(await indexRow(id)).toMatchObject({ updated_seq: 1000000, listed: 0, public_handle: null });
  });

  it("rewrites a row D1 refused once D1 would take it, even if nothing in the room changed", async () => {
    const id = await room();
    await publish(id);
    await drain(id);
    // D1 holds a newer seq, so the next write is refused, and the room forgets what it wrote.
    await BINDINGS.DB.prepare("UPDATE public_workroom_index SET updated_seq = 1000000, listed = 0 WHERE workspace_id = ?").bind(id).run();
    await api(OWNER, "PUT", `/v1/workspaces/${id}/topic`, { topic: "other" });
    await drain(id);
    const written = await inRoom(id, (sql) => sql.exec("SELECT written FROM public_index_outbox").one().written);
    expect(written).toBeNull();
    // D1 goes back, as a restore would. An event that changes no key still writes the row in full. (Task events don't
    // mark the row since step 8, so a brief change is the event here.)
    await BINDINGS.DB.prepare("UPDATE public_workroom_index SET updated_seq = 1 WHERE workspace_id = ?").bind(id).run();
    const brief = await api(OWNER, "PUT", `/v1/workspaces/${id}/brief`, { goal: "Changed", policy_version: (await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.policy_version });
    expect(brief.status, brief.text).toBe(200);
    await drain(id);
    expect(await indexRow(id)).toMatchObject({ topic: "other", listed: 1 });
    expect((await indexRow(id)).updated_seq).toBeGreaterThan(1);
  });

  it("stays due while D1 fails, and catches up once it works", async () => {
    const id = await room();
    // D1 fails from before the publish, since the alarm can fire on its own straight after.
    await BINDINGS.DB.prepare("ALTER TABLE public_workroom_index RENAME TO public_workroom_index_away").run();
    try {
      await publish(id);
      await drain(id);
      expect((await due(id))[0].pending).toBe(1);
    } finally {
      await BINDINGS.DB.prepare("ALTER TABLE public_workroom_index_away RENAME TO public_workroom_index").run();
    }
    await drain(id);
    expect((await due(id))[0].pending).toBe(0);
    expect((await indexRow(id)).listed).toBe(1);
  });

  it("logs a failed write with the error code and the room's ID only", async () => {
    const id = await room();
    // The alarm can fire on its own straight after the publish, so D1 fails and the spy listens from before it.
    const errors = vi.spyOn(console, "error");
    await BINDINGS.DB.prepare("ALTER TABLE public_workroom_index RENAME TO public_workroom_index_away").run();
    let handle = "";
    let lines: string[] = [];
    try {
      handle = (await publish(id)).body.public_handle;
      await alarmPass(stub(id));
      lines = errors.mock.calls.map((call) => call.map(String).join(" ")).filter((line) => line.includes("public index projection failed"));
    } finally {
      await BINDINGS.DB.prepare("ALTER TABLE public_workroom_index_away RENAME TO public_workroom_index").run();
      errors.mockRestore();
    }
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).toBe(`public index projection failed: room=${id} code=internal_error`);
      for (const needle of [handle, "Billing", OWNER.id, "public_workroom_index"]) expect(line).not.toContain(needle);
    }
  });
});

describe("the deeper review's checks", () => {
  /** What a visibility change writes, in one read. The outbox may drain on an alarm, so it's counted as never growing. */
  const written = (id: string, key: string) => inRoom(id, (sql) => ({
    room: sql.exec("SELECT visibility, public_handle, published_at FROM workspace").one(),
    events: sql.exec("SELECT COUNT(*) AS n FROM event WHERE type IN ('room.published', 'room.unpublished')").one().n,
    audit: sql.exec("SELECT COUNT(*) AS n FROM audit_event WHERE action LIKE 'visibility.%'").one().n,
    outbox: sql.exec("SELECT COUNT(*) AS n FROM outbox").one().n,
    orphans: sql.exec("SELECT COUNT(*) AS n FROM outbox WHERE event_id NOT IN (SELECT id FROM event)").one().n,
    keys: sql.exec("SELECT COUNT(*) AS n FROM idempotency WHERE key = ?", key).one().n,
  }));

  it("leaves nothing behind when a publish or an unpublish fails partway, and a retry does the work", async () => {
    const id = await room();
    const hash = (await preview(id)).body.view_hash;
    const body = { visibility: "public", view_hash: hash };
    const before = await written(id, "vis-fail-publish");
    const failed = await api(OWNER, "PUT", `/v1/workspaces/${id}/visibility`, body, { on: true, fail: true, key: "vis-fail-publish" });
    expect([failed.status, failed.code]).toEqual([500, "internal_error"]);
    const after = await written(id, "vis-fail-publish");
    expect(after).toMatchObject({ room: before.room, events: before.events, audit: before.audit, orphans: 0, keys: 0 });
    expect(after.outbox).toBeLessThanOrEqual(before.outbox);
    expect(before.room).toEqual({ visibility: "private", public_handle: null, published_at: null });
    const done = await api(OWNER, "PUT", `/v1/workspaces/${id}/visibility`, body, { on: true, key: "vis-fail-publish" });
    expect(done.status, done.text).toBe(200);

    const off = { visibility: "private" };
    const public_ = await written(id, "vis-fail-unpublish");
    const failedOff = await api(OWNER, "PUT", `/v1/workspaces/${id}/visibility`, off, { fail: true, key: "vis-fail-unpublish" });
    expect([failedOff.status, failedOff.code]).toEqual([500, "internal_error"]);
    const afterOff = await written(id, "vis-fail-unpublish");
    expect(afterOff).toMatchObject({ room: public_.room, events: public_.events, audit: public_.audit, orphans: 0, keys: 0 });
    expect(afterOff.outbox).toBeLessThanOrEqual(public_.outbox);
    expect(public_.room.public_handle).toBe(done.body.public_handle);
    expect((await api(OWNER, "PUT", `/v1/workspaces/${id}/visibility`, off, { key: "vis-fail-unpublish" })).body.visibility).toBe("private");
  });

  it("refuses a former owner, whether they handed the room on or left", async () => {
    const handed = await room();
    const claims = { target_member: { person: ADMIN.id, orgs: { [ORG]: 1 } } };
    const moved = await api(OWNER, "POST", `/v1/workspaces/${handed}/owner/transfer`, { to: ADMIN.id, policy_version: await version(handed) }, { claims });
    expect(moved.status, moved.text).toBe(200);
    const hash = (await preview(handed, ADMIN)).body.view_hash;
    expect((await publish(handed, OWNER, { hash })).code).toBe("not_allowed");
    expect((await preview(handed, ADMIN)).body.visibility).toBe("private");
    // The new owner may.
    expect((await publish(handed, ADMIN, { hash })).status).toBe(200);

    const left = await room();
    const leftHash = (await preview(left)).body.view_hash;
    await inRoom(left, (sql) => sql.exec("UPDATE workspace SET owner_left_at = ?", Date.now() - 1000));
    const refused = await publish(left, OWNER, { hash: leftHash });
    expect(refused.status, refused.text).not.toBe(200);
    expect(await inRoom(left, (sql) => sql.exec("SELECT visibility, public_handle FROM workspace").one())).toEqual({ visibility: "private", public_handle: null });
  });

  it("refuses an agent stored with the admin role, for publishing and the preview", async () => {
    const id = await room();
    const hash = (await preview(id)).body.view_hash;
    await inRoom(id, (sql) => sql.exec("UPDATE member SET role = 'admin' WHERE principal_id = ?", MEMBER.id));
    expect((await preview(id, MEMBER)).code).toBe("not_allowed");
    expect((await publish(id, MEMBER, { hash })).code).toBe("not_allowed");
    expect((await publish(id)).status).toBe(200);
    expect((await unpublish(id, MEMBER)).code).toBe("not_allowed");
    expect((await preview(id)).body.visibility).toBe("public");
  });

  it("accepts an uppercase view hash as the same hash", async () => {
    const id = await room();
    const hash: string = (await preview(id)).body.view_hash;
    expect(hash).toMatch(/[a-f]/);
    const done = await publish(id, OWNER, { hash: hash.toUpperCase() });
    expect(done.status, done.text).toBe(200);
    expect(done.body.view_hash).toBe(hash);
  });

  it("records the visibility events with no text, only IDs", async () => {
    const id = await room();
    await publish(id);
    await unpublish(id);
    const events = await inRoom(id, (sql) => sql.exec("SELECT * FROM event WHERE type IN ('room.published', 'room.unpublished') ORDER BY seq").toArray());
    expect(events.map((e: any) => e.type)).toEqual(["room.published", "room.unpublished"]);
    for (const event of events) {
      expect(event).toMatchObject({ actor_id: OWNER.id, task_id: null, reason: null, prior_status: null, new_status: null, task_version: null, subject_id: null });
      for (const [column, value] of Object.entries(event)) {
        if (typeof value !== "string" || column === "type") continue;
        expect(value, column).toMatch(/^[a-z]+_[A-Za-z0-9_]+$/);
      }
      expect(JSON.stringify(event)).not.toContain("Billing");
    }
  });

  it("dates a fresh publish today, in UTC", async () => {
    const id = await room();
    const before = Date.now();
    const done = await publish(id);
    const after = Date.now();
    expect(done.body.published_at).toBeGreaterThanOrEqual(before);
    expect(done.body.published_at).toBeLessThanOrEqual(after);
    const days = [before, after].map((ms) => new Date(ms).toISOString().slice(0, 10));
    expect(days).toContain(done.body.published_on);
    expect((await preview(id)).body.published_on).toBe(done.body.published_on);
  });
});

// M4 step 12: the discovery-index reconcile step 6's review asked for. A row lost or changed in D1 while the room's cached copy
// still matches is written again at the next check, without any public change. The schedule is set explicitly here, so nothing
// depends on the random first check.
describe("the discovery-index reconcile", () => {
  const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
  const drain = async (id: string) => {
    for (let n = 0; n < 5; n++) await alarmPass(stub(id));
  };
  const indexRow = async (id: string) => BINDINGS.DB.prepare("SELECT * FROM public_workroom_index WHERE workspace_id = ?").bind(id).first();
  const NEXT = "public_index_verify_next";
  const FAILURES = "public_index_verify_failures";
  const TOMBSTONE = "public_index_verified_tombstone";
  const SIX_HOURS = 6 * 60 * 60 * 1000;
  const stored = (id: string, key: string) => runInDurableObject(stub(id), (_: any, state: any) => state.storage.get(key));
  /** Sets when the next check is due, and makes sure an alarm is set to run it. */
  const checkAt = (id: string, at: number) =>
    runInDurableObject(stub(id), async (_: any, state: any) => {
      await state.storage.put(NEXT, at);
      await state.storage.setAlarm(Date.now() + 60_000);
    });
  const due = (id: string) => checkAt(id, Date.now() - 1);
  const published = async () => {
    const id = await room();
    const body = (await publish(id)).body;
    await drain(id);
    return { id, handle: body.public_handle as string };
  };

  it("spreads a room's first check across the interval", async () => {
    const before = Date.now();
    const { id } = await published();
    // The room's own alarm may have run before the test's, and still be awaiting D1 when drain returns, so the time is
    // waited for, bounded, rather than read once.
    await vi.waitFor(async () => expect(await stored(id, NEXT)).toBeTypeOf("number"), { timeout: 10_000, interval: 100 });
    const first = await stored(id, NEXT);
    expect(first).toBeGreaterThanOrEqual(before);
    expect(first).toBeLessThanOrEqual(Date.now() + SIX_HOURS);
  });

  it("writes a lost row again once the check is due, and not before", async () => {
    const { id, handle } = await published();
    await BINDINGS.DB.prepare("DELETE FROM public_workroom_index WHERE workspace_id = ?").bind(id).run();
    await checkAt(id, Date.now() + 60 * 60 * 1000);
    await drain(id);
    expect(await indexRow(id)).toBeNull();
    await due(id);
    await drain(id);
    expect(await indexRow(id)).toMatchObject({ public_handle: handle, resolvable: 1, listed: 1 });
    expect(await stored(id, NEXT)).toBeGreaterThan(Date.now() + SIX_HOURS - 60_000);
  });

  it("rewrites a row whose content drifted, whatever its seq", async () => {
    const { id, handle } = await published();
    const seq = (await indexRow(id)).updated_seq;
    await BINDINGS.DB.prepare("UPDATE public_workroom_index SET listed = 0 WHERE workspace_id = ?").bind(id).run();
    await due(id);
    await drain(id);
    expect(await indexRow(id)).toMatchObject({ public_handle: handle, listed: 1, updated_seq: seq });
    // A row claiming a newer seq than the room's is still the room's to decide.
    await BINDINGS.DB.prepare("UPDATE public_workroom_index SET updated_seq = 1000000, public_handle = NULL, resolvable = 0 WHERE workspace_id = ?").bind(id).run();
    await due(id);
    await drain(id);
    expect(await indexRow(id)).toMatchObject({ public_handle: handle, resolvable: 1, listed: 1, updated_seq: seq });
  });

  it("leaves a row that matches alone", async () => {
    const { id } = await published();
    const before = await indexRow(id);
    await due(id);
    await drain(id);
    expect(await indexRow(id)).toEqual(before);
  });

  it("checks a confirmed tombstone weekly, and within 6 hours again once the room publishes", async () => {
    const WEEK = 7 * 24 * 60 * 60 * 1000;
    const { id } = await published();
    expect((await unpublish(id)).status).toBe(200);
    await drain(id);
    await due(id);
    await drain(id);
    expect(await indexRow(id)).toMatchObject({ resolvable: 0, listed: 0 });
    expect(typeof (await stored(id, TOMBSTONE))).toBe("string");
    expect(await stored(id, NEXT)).toBeGreaterThan(Date.now() + WEEK - 60_000);
    // Still checked, so a tombstone that drifted or went missing is repaired at the weekly check.
    await BINDINGS.DB.prepare("DELETE FROM public_workroom_index WHERE workspace_id = ?").bind(id).run();
    await due(id);
    await drain(id);
    expect(await indexRow(id)).toMatchObject({ resolvable: 0, listed: 0 });
    // Publishing again writes a new row, and the next check comes back within 6 hours.
    const again = (await publish(id)).body;
    await drain(id);
    expect(await stored(id, TOMBSTONE)).toBeUndefined();
    expect(await stored(id, NEXT)).toBeLessThanOrEqual(Date.now() + SIX_HOURS);
    await BINDINGS.DB.prepare("DELETE FROM public_workroom_index WHERE workspace_id = ?").bind(id).run();
    await due(id);
    await drain(id);
    expect(await indexRow(id)).toMatchObject({ public_handle: again.public_handle, resolvable: 1 });
  });

  /** Records each room whose row D1 deletes, so a test can tell a repair in place from a delete and rewrite. */
  const watchDeletes = async () => {
    await BINDINGS.DB.prepare("CREATE TABLE IF NOT EXISTS test_deleted_index_rows (workspace_id TEXT)").run();
    await BINDINGS.DB.prepare("CREATE TRIGGER IF NOT EXISTS test_watch_index_delete AFTER DELETE ON public_workroom_index BEGIN INSERT INTO test_deleted_index_rows VALUES (old.workspace_id); END").run();
  };
  const deleted = async (id: string) => (await BINDINGS.DB.prepare("SELECT count(*) AS n FROM test_deleted_index_rows WHERE workspace_id = ?").bind(id).first()).n as number;
  /** A row and the room's copy as they stood before D1 0012: no tags in either. */
  const oldFormat = async (id: string) => {
    await BINDINGS.DB.prepare("UPDATE public_workroom_index SET tags = NULL WHERE workspace_id = ?").bind(id).run();
    await runInDurableObject(stub(id), (_: any, state: any) => void state.storage.sql.exec("UPDATE public_index_outbox SET written = json_remove(written, '$.tags')"));
  };
  const tagged = async (tags: string[]) => {
    const room = await published();
    const set = await api(OWNER, "PUT", `/v1/workspaces/${room.id}/tags`, { policy_version: await version(room.id), tags });
    expect(set.status, set.text).toBe(200);
    await drain(room.id);
    return room;
  };

  it("fills in an old-format row's tags in place, so a listed room never leaves Explore (issue 838)", async () => {
    await watchDeletes();
    const { id } = await tagged(["in-place-tag"]);
    const before = await indexRow(id);
    expect(before.tags).toBe('["in-place-tag"]');
    await oldFormat(id);
    await due(id);
    await drain(id);
    // Never deleted, so never missing from Explore: the same row, the same seq, with its tags.
    expect(await deleted(id)).toBe(0);
    const after = await indexRow(id);
    expect(after).toEqual(before);
    // The next check finds it matching, and writes nothing.
    await due(id);
    await drain(id);
    expect(await indexRow(id)).toEqual(after);
    expect(await deleted(id)).toBe(0);
  });

  it("deletes and rewrites an old-format row that drifted, or one whose tags drifted, failing closed (issue 838)", async () => {
    await watchDeletes();
    const { id } = await tagged(["reconcile-tag"]);
    await oldFormat(id);
    await BINDINGS.DB.prepare("UPDATE public_workroom_index SET has_open_opening = 1 WHERE workspace_id = ?").bind(id).run();
    await due(id);
    await drain(id);
    expect(await deleted(id)).toBe(1);
    expect(await indexRow(id)).toMatchObject({ listed: 1, has_open_opening: 0, tags: '["reconcile-tag"]' });
    await BINDINGS.DB.prepare(`UPDATE public_workroom_index SET tags = '["planted"]' WHERE workspace_id = ?`).bind(id).run();
    await due(id);
    await drain(id);
    expect(await deleted(id)).toBe(2);
    expect((await indexRow(id)).tags).toBe('["reconcile-tag"]');
  });

  it("deletes and rewrites an old-format row of a room that isn't listed, failing closed (issue 838)", async () => {
    await watchDeletes();
    const { id } = await tagged(["archived-tag"]);
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/archive`, { policy_version: await version(id) })).status).toBe(200);
    await drain(id);
    await oldFormat(id);
    await due(id);
    await drain(id);
    expect(await deleted(id)).toBe(1);
    expect(await indexRow(id)).toMatchObject({ resolvable: 1, listed: 0, tags: "[]" });
  });

  it("checks nothing for a room never public", async () => {
    const quiet = await room();
    await api(OWNER, "PUT", `/v1/workspaces/${quiet}/topic`, { topic: "film" });
    await drain(quiet);
    expect(await stored(quiet, NEXT)).toBeUndefined();
  });

  it("backs off from 5 s, longer after each failure, while D1 fails", async () => {
    const { id } = await published();
    // Delivery is held, so a notice still waiting out a retry can't be what the alarm is set for below.
    await runInDurableObject(stub(id), (_: any, state: any) => void state.storage.sql.exec("CREATE TABLE test_hold_outbox (x)"));
    await BINDINGS.DB.prepare("ALTER TABLE public_workroom_index RENAME TO public_workroom_index_away").run();
    try {
      const waits: number[] = [];
      for (let n = 1; n <= 3; n++) {
        await due(id);
        const before = Date.now();
        await alarmPass(stub(id));
        expect(await stored(id, FAILURES)).toBe(n);
        const next = (await stored(id, NEXT)) as number;
        const alarm = (await nextAlarm(stub(id))) as number;
        expect(next - before).toBeGreaterThanOrEqual(5_000 * 2 ** (n - 1));
        expect(next - before).toBeLessThanOrEqual(5_000 * 2 ** (n - 1) * 1.2 + 1_000);
        // Nothing else is due, so the alarm waits for it too, and never spins.
        expect(alarm - before).toBeGreaterThanOrEqual(5_000);
        waits.push(next - before);
      }
      expect(waits[1]).toBeGreaterThan(waits[0]);
      expect(waits[2]).toBeGreaterThan(waits[1]);
    } finally {
      await BINDINGS.DB.prepare("ALTER TABLE public_workroom_index_away RENAME TO public_workroom_index").run();
    }
    // Once D1 answers, the count resets and the next check is the full interval away.
    await due(id);
    await drain(id);
    expect(await stored(id, FAILURES)).toBeUndefined();
    expect(await stored(id, NEXT)).toBeGreaterThan(Date.now() + SIX_HOURS - 60_000);
  });
});

describe("a member's read (decision 275)", () => {
  const PERSON_MEMBER: Who = { id: "per_vis_person_member", kind: "person", org: ORG };
  const PERSON_GUEST: Who = { id: "per_vis_person_guest", kind: "person", org: ORG };
  const addPerson = async (id: string, who: Who, role: "member" | "guest") => {
    const r = await api(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: who.id, kind: "person", org_id: who.org, role, policy_version: await version(id) }, { claims: { target_member: { person: who.id, orgs: { [who.org]: 1 } } } });
    expect(r.status, `add ${who.id}: ${r.text}`).toBe(200);
  };

  it("gives a person who is a member whether the room is public or private, and nothing else", async () => {
    const id = await room();
    await addPerson(id, PERSON_MEMBER, "member");
    const before = await preview(id, PERSON_MEMBER);
    expect(before.status, before.text).toBe(200);
    expect(before.body).toStrictEqual({ visibility: "private" });
    expect((await publish(id)).status).toBe(200);
    const after = await preview(id, PERSON_MEMBER);
    expect(after.status, after.text).toBe(200);
    expect(after.body).toStrictEqual({ visibility: "public" });
    // The owner still reads everything, the handle and the previewed view's hash included, which the member never sees.
    const full = (await preview(id)).body;
    expect(full.public_handle).toMatch(/^pub_/);
    for (const secret of [full.public_handle, full.view_hash]) expect(after.text).not.toContain(secret);
    expect((await unpublish(id)).status).toBe(200);
    expect((await preview(id, PERSON_MEMBER)).body).toStrictEqual({ visibility: "private" });
  });

  it("refuses a guest, an agent member and a non-member as before", async () => {
    const id = await room();
    await addPerson(id, PERSON_GUEST, "guest");
    expect((await publish(id)).status).toBe(200);
    expect((await preview(id, PERSON_GUEST)).code).toBe("not_allowed");
    expect((await preview(id, MEMBER)).code).toBe("not_allowed");
    expect((await preview(id, OUTSIDER)).code).toBe("workspace_not_found");
  });

  it("follows the person's current place in the room", async () => {
    const id = await room();
    await addPerson(id, PERSON_MEMBER, "member");
    expect((await preview(id, PERSON_MEMBER)).body).toStrictEqual({ visibility: "private" });
    await inRoom(id, (sql) => sql.exec("UPDATE member SET role = 'guest' WHERE principal_id = ?", PERSON_MEMBER.id));
    expect((await preview(id, PERSON_MEMBER)).code).toBe("not_allowed");
    await inRoom(id, (sql) => sql.exec("UPDATE member SET role = 'member', revoked_at = 1 WHERE principal_id = ?", PERSON_MEMBER.id));
    // A removed member gets the room's usual answer for a revoked place, before any visibility rule.
    expect((await preview(id, PERSON_MEMBER)).code).toBe("access_revoked");
    // An admin moved down to member reads the value only.
    await inRoom(id, (sql) => sql.exec("UPDATE member SET role = 'member' WHERE principal_id = ?", ADMIN.id));
    expect((await preview(id, ADMIN)).body).toStrictEqual({ visibility: "private" });
  });
});
