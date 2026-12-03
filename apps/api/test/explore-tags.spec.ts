import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";

// Tags in Explore (issue 838, the architect's ruling 10 of 2026-12-02). Only a room that's public and listed has its tags in
// Explore: on its entry, in its preview, in the tag filter and in the suggestions, which come only from the index. A
// private or unlisted room's tags never reach the index, and a room that goes private, is archived or loses a tag has its
// row written again, so the stale tags vanish. The room confirms every entry, so a tag removed since its row was written
// doesn't keep it in a filtered page. Each test's tags are its own, since the index is shared.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[]; gen?: number };
const ORG = "org_tag";
const OWNER: Who = { id: "per_tag_owner", kind: "person", org: ORG, adminOrgs: [ORG] };
const ADMIN: Who = { id: "per_tag_admin", kind: "person", org: ORG };
const STAFF: Who = { id: "per_tag_staff", kind: "person", org: ORG };
const AGENT: Who = { id: "agt_tag_member", org: ORG };
const STRANGER: Who = { id: "per_tag_stranger", kind: "person", org: "org_tag_x", adminOrgs: ["org_tag_x"] };
// Listed in the test configuration's OPERATORS.
const OPERATOR: Who = { id: "per_operator_one", kind: "person", org: "org_podster" };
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
  if (method !== "GET") headers["idempotency-key"] = opts.key ?? `xtag-key-${++counter}`;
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

/** A room with person review on, so it may go public, whose alarms the test runs. */
async function room(name = "Tagged room") {
  const id: string = (await api(OWNER, "POST", "/v1/workspaces", { name, goal: "Ship the tracker", context: "Notes" })).body.id;
  madeRooms.push(id);
  const r = await api(OWNER, "PUT", `/v1/workspaces/${id}/review-policy`, { require_person: true, policy_version: await version(id) });
  expect(r.status, r.text).toBe(200);
  await manualAlarms(stub(id));
  return id;
}
const unique = (word: string) => `${word}-${crypto.randomUUID().slice(0, 8)}`;
const explore = (query = "") => api(STRANGER, "GET", `/v1/public/explore${query}`, undefined, { on: true });
const preview = (handle: string) => api(STRANGER, "GET", `/v1/public/explore/${handle}`, undefined, { on: true });
const byTag = (...tags: string[]) => explore(`?${tags.map((t) => `tag=${encodeURIComponent(t)}`).join("&")}`);
const handles = (read: { body: any }) => read.body.workrooms.map((w: any) => w.handle);
const indexRow = (id: string) => BINDINGS.DB.prepare("SELECT * FROM public_workroom_index WHERE workspace_id = ?").bind(id).first();

describe("tags in Explore", () => {
  it("show on a public, listed room's entry and preview, filter it, and are suggested, never on its page", async () => {
    const [first, second] = [unique("listed"), unique("shared")];
    const id = await room("Listed tagged room");
    expect((await setTags(OWNER, id, [first, second])).status).toBe(200);
    const handle = await publish(id);
    expect((await indexRow(id)).tags).toBe(JSON.stringify([first, second]));
    const page = await explore();
    expect(page.status, page.text).toBe(200);
    expect(page.body.workrooms.find((w: any) => w.handle === handle).tags).toEqual([first, second]);
    // Beside the view, never in it.
    expect(page.body.workrooms.find((w: any) => w.handle === handle).content).not.toHaveProperty("tags");
    expect(page.body.suggested_tags).toEqual(expect.arrayContaining([first, second]));
    expect(handles(await byTag(first))).toEqual([handle]);
    // A filter is normalized as the room keeps its tags, and several must all match.
    expect(handles(await byTag(` ${first.toUpperCase()} `))).toEqual([handle]);
    expect(handles(await byTag(first, second))).toEqual([handle]);
    expect(handles(await byTag(first, unique("absent")))).toEqual([]);
    // Combined with the open-role filter: this room has no open role.
    expect(handles(await explore(`?tag=${first}&open=true`))).toEqual([]);
    expect((await preview(handle)).body.tags).toEqual([first, second]);
    const publicPage = await api("public", "GET", `/v1/public/workrooms/${handle}`, undefined, { on: true });
    expect(publicPage.text).not.toContain(first);
  });

  it("never reach the index, a filter or the suggestions from a private room", async () => {
    const secret = unique("private");
    const id = await room("Private tagged room");
    expect((await setTags(OWNER, id, [secret])).status).toBe(200);
    await drain(id);
    // A private room never published writes no row at all, so its tags can't be in the index.
    expect(await indexRow(id)).toBeNull();
    const page = await explore();
    expect(page.text).not.toContain(secret);
    expect(handles(await byTag(secret))).toEqual([]);
    expect((await byTag(secret)).text).not.toContain(secret);
  });

  it("leave the index when a public room is archived and so unlisted", async () => {
    const tag = unique("unlisted");
    const id = await room("Unlisted tagged room");
    expect((await setTags(OWNER, id, [tag])).status).toBe(200);
    const handle = await publish(id);
    expect((await explore()).body.suggested_tags).toContain(tag);
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/archive`, { policy_version: await version(id) })).status).toBe(200);
    await drain(id);
    // Still resolvable (decision 152), but not listed, so it holds no tags.
    expect(await indexRow(id)).toMatchObject({ resolvable: 1, listed: 0, tags: "[]" });
    const page = await explore();
    expect(page.text).not.toContain(tag);
    expect(handles(await byTag(tag))).toEqual([]);
    expect((await preview(handle)).code).toBe("workspace_not_found");
  });

  it("vanish when a public room is made private", async () => {
    const tag = unique("turned");
    const id = await room("Turned private room");
    expect((await setTags(OWNER, id, [tag])).status).toBe(200);
    const handle = await publish(id);
    expect(handles(await byTag(tag))).toEqual([handle]);
    expect((await api(OWNER, "PUT", `/v1/workspaces/${id}/visibility`, { visibility: "private" })).status).toBe(200);
    // Before the row is written again, the room already refuses the entry.
    expect(handles(await byTag(tag))).toEqual([]);
    await drain(id);
    expect(await indexRow(id)).toMatchObject({ resolvable: 0, listed: 0, tags: "[]" });
    const page = await explore();
    expect(page.text).not.toContain(tag);
    expect(page.body.suggested_tags).not.toContain(tag);
    // The room still keeps them, for those who see its brief.
    expect((await api(OWNER, "GET", `/v1/workspaces/${id}/brief`)).body.tags).toEqual([tag]);
  });

  it("leave the entry, the filter, the preview and the index when an operator suspends the room", async () => {
    const tag = unique("suspended");
    const id = await room("Suspended tagged room");
    expect((await setTags(OWNER, id, [tag])).status).toBe(200);
    const handle = await publish(id);
    expect(handles(await byTag(tag))).toEqual([handle]);
    const suspended = await api(OPERATOR, "POST", `/v1/moderation/rooms/${handle}/suspend`, { reason: "abuse" }, { on: true });
    expect(suspended.status, suspended.text).toBe(200);
    // The room refuses at once, before its row is written again.
    expect(handles(await byTag(tag))).toEqual([]);
    expect((await preview(handle)).code).toBe("workspace_not_found");
    await drain(id);
    expect(await indexRow(id)).toMatchObject({ resolvable: 0, listed: 0, tags: "[]" });
    const page = await explore();
    expect(page.text).not.toContain(tag);
    expect(page.body.suggested_tags).not.toContain(tag);
  });

  it("drop a removed tag from the filter at once and from the index and suggestions once the row is written", async () => {
    const [kept, removed] = [unique("kept"), unique("removed")];
    const id = await room("Retagged room");
    expect((await setTags(OWNER, id, [kept, removed])).status).toBe(200);
    const handle = await publish(id);
    expect(handles(await byTag(removed))).toEqual([handle]);
    expect((await setTags(OWNER, id, [kept])).status).toBe(200);
    // The row still has it until the room's alarm writes it, but the room confirms each entry from its tags now.
    expect((await indexRow(id)).tags).toBe(JSON.stringify([kept, removed]));
    expect(handles(await byTag(removed))).toEqual([]);
    await drain(id);
    expect((await indexRow(id)).tags).toBe(JSON.stringify([kept]));
    const page = await explore();
    expect(page.body.suggested_tags).toContain(kept);
    expect(page.body.suggested_tags).not.toContain(removed);
    expect(page.body.workrooms.find((w: any) => w.handle === handle).tags).toEqual([kept]);
    expect(handles(await byTag(kept))).toEqual([handle]);
  });

  it("refuse a bad tag filter, and more than 10", async () => {
    const eleven = Array.from({ length: 11 }, (_, i) => `t${i}`);
    for (const bad of ["?tag=", "?tag=%20%20", `?tag=${"x".repeat(33)}`, "?tag=two%0Alines", `?${eleven.map((t) => `tag=${t}`).join("&")}`]) {
      expect((await explore(bad)).code, bad).toBe("invalid_argument");
    }
    // Ten is fine, and a repeat counts once.
    expect((await explore(`?${[...eleven.slice(0, 10), "T0"].map((t) => `tag=${t}`).join("&")}`)).status).toBe(200);
  });

  it("are empty, with no suggestions, while public rooms are off", async () => {
    const off = await api(STRANGER, "GET", "/v1/public/explore");
    expect(off.body).toEqual({ workrooms: [], next_cursor: null, suggested_tags: [] });
  });
});
