import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";

// A room's tags (issue 782; the architect's ruling 3 of 2026-12-01): free text, trimmed and lowercased, at most 32
// characters each and 10 a room; read with the brief by everyone in the room; changed only by those who may change the
// brief; and never in the public page or its publish preview. Explore shows them only for a room that's public and listed
// (issue 838, ruling 10 of 2026-12-02): see explore-tags.spec.ts.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[]; gen?: number };
const ORG = "org_tag";
const OWNER: Who = { id: "per_tag_owner", kind: "person", org: ORG, adminOrgs: [ORG] };
const ADMIN: Who = { id: "per_tag_admin", kind: "person", org: ORG };
const STAFF: Who = { id: "per_tag_staff", kind: "person", org: ORG };
const AGENT: Who = { id: "agt_tag_member", org: ORG };
const STRANGER: Who = { id: "per_tag_stranger", kind: "person", org: "org_tag_x", adminOrgs: ["org_tag_x"] };
const orgAdmin = (org: string): Who => ({ id: `per_tag_orgadmin_${org}`, kind: "person", org, adminOrgs: [org] });

async function assertion(who: Who, claims: object = {}) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  return new SignJWT({ kind: who.kind ?? "agent", org: who.org, ...(isAgent ? { gen: who.gen ?? 1 } : { orgs: [who.org], admin_orgs: who.adminOrgs ?? [] }), ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}
/** What the gateway's `PublicReads` mints: `kind: public`, and no subject or anything else. */
async function publicAssertion() {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "public" })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
type Opts = { claims?: object; key?: string; on?: boolean; fail?: boolean };
async function api(who: Who | "public", method: string, path: string, body?: unknown, opts: Opts = {}) {
  const token = who === "public" ? await publicAssertion() : await assertion(who, opts.claims ?? {});
  const headers: Record<string, string> = { "x-podster-assertion": token, "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = opts.key ?? `tag-key-${++counter}`;
  if (opts.on) headers["x-test-public-rooms"] = "on";
  if (opts.fail) headers["x-test-fail"] = "1";
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  let parsed: any = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  return { status: res.status, body: parsed, code: parsed?.error?.code, text };
}

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const res = await SELF.fetch(`https://api.internal/v1/agents/${AGENT.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(orgAdmin(ORG)) }, body: JSON.stringify({ org_id: ORG, name: AGENT.id }) });
  if (res.status !== 200) throw new Error(`register: ${res.status}`);
});

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql));
const version = async (id: string) => (await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.policy_version;
const tagsPath = (id: string) => `/v1/workspaces/${id}/tags`;
const setTags = async (who: Who, id: string, tags: unknown, opts: Opts = {}) => api(who, "PUT", tagsPath(id), { policy_version: await version(id), tags }, opts);
const drain = async (id: string) => {
  for (let n = 0; n < 5; n++) await alarmPass(stub(id));
};
async function publish(id: string) {
  const hash = (await api(OWNER, "GET", `/v1/workspaces/${id}/visibility`)).body.view_hash;
  const done = await api(OWNER, "PUT", `/v1/workspaces/${id}/visibility`, { visibility: "public", view_hash: hash }, { on: true });
  expect(done.status, done.text).toBe(200);
  await drain(id);
  return done.body.public_handle as string;
}

const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
});

/** A room with a human admin, a person member and an agent member, person review on so it may go public. */
async function room() {
  const id: string = (await api(OWNER, "POST", "/v1/workspaces", { name: "Tagged room", goal: "Ship the tracker", context: "Notes" })).body.id;
  madeRooms.push(id);
  for (const [who, role] of [[ADMIN, "admin"], [STAFF, "member"], [AGENT, "member"]] as const) {
    const claims = who.kind === "person" ? { target_member: { person: who.id, orgs: { [who.org]: 1 } } } : {};
    const r = await api(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: who.id, kind: who.kind ?? "agent", org_id: who.org, role, policy_version: await version(id) }, { claims });
    expect(r.status, `add ${who.id}: ${r.text}`).toBe(200);
  }
  const r = await api(OWNER, "PUT", `/v1/workspaces/${id}/review-policy`, { require_person: true, policy_version: await version(id) });
  expect(r.status, r.text).toBe(200);
  await manualAlarms(stub(id));
  return id;
}

describe("a room's tags", () => {
  it("start empty, and are trimmed, lowercased and kept once each, in order", async () => {
    const id = await room();
    expect((await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.tags).toEqual([]);
    expect((await api(AGENT, "GET", `/v1/workspaces/${id}/brief`)).body.tags).toEqual([]);
    const set = await setTags(OWNER, id, ["  Rust ", "WEB Apps", "rust", "ÉCOLE"]);
    expect(set.status, set.text).toBe(200);
    expect(set.body).toEqual({ tags: ["rust", "web apps", "école"] });
    // Everyone who reads the brief reads them: the room read and the brief read, people and agents alike.
    for (const who of [OWNER, ADMIN, STAFF, AGENT]) {
      expect((await api(who, "GET", `/v1/workspaces/${id}`)).body.tags, who.id).toEqual(["rust", "web apps", "école"]);
      expect((await api(who, "GET", `/v1/workspaces/${id}/brief`)).body.tags, who.id).toEqual(["rust", "web apps", "école"]);
    }
    // An admin may change them too, and a new set replaces the old one whole; an empty one clears them.
    expect((await setTags(ADMIN, id, ["api"])).body).toEqual({ tags: ["api"] });
    expect((await setTags(OWNER, id, [])).body).toEqual({ tags: [] });
    expect((await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.tags).toEqual([]);
  });

  it("hold at most 10 a room and 32 characters each, and refuse anything else whole", async () => {
    const id = await room();
    const ten = Array.from({ length: 10 }, (_, i) => `tag${i}`);
    expect((await setTags(OWNER, id, ten)).body.tags).toEqual(ten);
    expect((await setTags(OWNER, id, [...ten, "tag10"])).code).toBe("limit_exceeded");
    // A duplicate after lowercasing counts once, so it still fits.
    expect((await setTags(OWNER, id, [...ten, "TAG0"])).body.tags).toEqual(ten);
    expect((await setTags(OWNER, id, ["x".repeat(32)])).body.tags).toEqual(["x".repeat(32)]);
    for (const bad of [["x".repeat(33)], [""], ["   "], ["two\nlines"], [1], [null], "rust", null, { rust: true }]) {
      expect((await setTags(OWNER, id, bad)).code, JSON.stringify(bad)).toBe("invalid_argument");
    }
    expect((await api(OWNER, "PUT", tagsPath(id), { policy_version: await version(id) })).code).toBe("invalid_argument");
    expect((await api(OWNER, "PUT", tagsPath(id), { policy_version: await version(id), tags: [], goal: "x" })).code).toBe("invalid_argument");
    expect((await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.tags).toEqual(["x".repeat(32)]);
    // The table holds the same limits, whatever writes to it.
    const refused = await inRoom(id, (sql) => {
      const tries: boolean[] = [];
      for (const [tag, position] of [["Upper", 1], ["y".repeat(33), 1], [" padded", 1], ["late", 10]] as const) {
        try { sql.exec("INSERT INTO room_tag (tag, position) VALUES (?, ?)", tag, position); tries.push(false); } catch { tries.push(true); }
      }
      return tries;
    });
    expect(refused).toEqual([true, true, true, true]);
  });

  it("can't be changed by a member, an agent, an outsider, from a stale form or in an archived room", async () => {
    const id = await room();
    await setTags(OWNER, id, ["kept"]);
    for (const who of [STAFF, AGENT]) expect((await setTags(who, id, ["mine"])).code, who.id).toBe("not_allowed");
    expect((await setTags(STRANGER, id, ["mine"])).code).toBe("workspace_not_found");
    const stale = await version(id);
    // Every audited change moves the room's policy version, a change of tags included, so the old form is stale.
    expect((await setTags(OWNER, id, ["kept", "newer"])).status).toBe(200);
    expect((await api(OWNER, "PUT", tagsPath(id), { policy_version: stale, tags: ["old form"] })).code).toBe("version_conflict");
    expect((await setTags(OWNER, id, ["kept"])).status).toBe(200);
    expect((await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.tags).toEqual(["kept"]);
    const failed = await setTags(OWNER, id, ["lost"], { fail: true });
    expect(failed.status).toBe(500);
    expect((await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.tags).toEqual(["kept"]);
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/archive`, { policy_version: await version(id) })).status).toBe(200);
    expect((await setTags(OWNER, id, ["late"])).code).toBe("workspace_archived");
    expect((await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.tags).toEqual(["kept"]);
  });

  it("keep their words out of the audit log and events, tell the room, and give one change on a retry", async () => {
    const id = await room();
    const body = { policy_version: await version(id), tags: ["secret-tag-text"] };
    const key = `tag-retry-${crypto.randomUUID()}`;
    expect((await api(OWNER, "PUT", tagsPath(id), body, { key })).status).toBe(200);
    const audited = async () => (await api(OWNER, "GET", `/v1/workspaces/${id}/audit`)).body.audit.filter((a: any) => a.action === "workspace.tags_changed");
    expect((await api(OWNER, "PUT", tagsPath(id), body, { key })).body).toEqual({ tags: ["secret-tag-text"] });
    const entries = await audited();
    expect(entries).toHaveLength(1);
    expect([JSON.parse(entries[0].prior_json), JSON.parse(entries[0].new_json)]).toEqual([{ count: 0 }, { count: 1 }]);
    // The same set again changes nothing and tells no one.
    expect((await setTags(OWNER, id, ["Secret-Tag-Text "])).body).toEqual({ tags: ["secret-tag-text"] });
    expect(await audited()).toHaveLength(1);
    const events = (await api(OWNER, "GET", `/v1/workspaces/${id}/events`)).body.events;
    expect(events.filter((e: any) => e.type === "workspace.tags_changed")).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain("secret-tag-text");
    expect(JSON.stringify((await api(OWNER, "GET", `/v1/workspaces/${id}/audit`)).body)).not.toContain("secret-tag-text");
    // Everyone else in the room hears of it, the agent included, by the event's type alone.
    await vi.waitFor(async () => {
      const inbox = await api(AGENT, "GET", "/v1/inbox?limit=50");
      expect(JSON.stringify(inbox.body)).toContain("workspace.tags_changed");
      expect(JSON.stringify(inbox.body)).not.toContain("secret-tag-text");
    });
  });

  it("stay out of the publish preview and the public page, and changing them needs no new hash", async () => {
    const id = await room();
    expect((await setTags(OWNER, id, ["canary-tag"])).status).toBe(200);
    const preview = await api(OWNER, "GET", `/v1/workspaces/${id}/visibility`);
    expect(preview.status, preview.text).toBe(200);
    expect(JSON.stringify(preview.body)).not.toContain("canary-tag");
    expect(preview.body.preview).not.toHaveProperty("tags");
    const handle = await publish(id);
    const page = await api("public", "GET", `/v1/public/workrooms/${handle}`, undefined, { on: true });
    expect(page.status, page.text).toBe(200);
    expect(page.body.content.goal).toBe("Ship the tracker");
    expect(page.text).not.toContain("canary-tag");
    expect(page.text).not.toContain('"tags"');
    // Changing them while public changes nothing the public page shows, so the published view needs no new hash.
    expect((await setTags(OWNER, id, ["another-canary"])).status).toBe(200);
    await drain(id);
    const again = await api("public", "GET", `/v1/public/workrooms/${handle}`, undefined, { on: true });
    expect(again.text).toBe(page.text);
  });

  it("reach a room made before them as none, and the step runs again safely over rows it holds", async () => {
    const id = await room();
    const latest = await inRoom(id, (sql) => sql.exec("SELECT version FROM schema_version").one().version as number);
    await inRoom(id, (sql) => {
      sql.exec("DROP TABLE room_tag");
      // Ten steps back, this one and the nine after it: steps 76 (decisions), 77 (notifications), 78 (a copy's retirement),
      // 79 (an archived decision), 80 (an archived task), 81 (the Decisions switch), 82 (an opening's catalog ID), 83
      // (no-code tasks) and 84 (the Release branch's moves) come after this one and run again safely too.
      sql.exec("UPDATE schema_version SET version = version - 10");
    });
    expect((await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.tags).toEqual([]);
    expect(await inRoom(id, (sql) => sql.exec("SELECT version FROM schema_version").one().version)).toBe(latest);
    await setTags(OWNER, id, ["kept"]);
    await inRoom(id, (sql) => sql.exec("UPDATE schema_version SET version = version - 10"));
    expect((await api(OWNER, "GET", `/v1/workspaces/${id}/brief`)).body.tags).toEqual(["kept"]);
  });
});
