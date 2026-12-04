import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { Env } from "../src/index";
import { withMemberNames } from "../src/member-names";

// Issue 784: a person's room read names the people on the rows the API already sent them, from the gateway's own rows.
// Never a row the API left out, never an email or an image, nothing on an agent's row, and nothing to anyone outside.

const BASE = "https://gateway.test";
const e = env as unknown as Env & { TEST_DIRECTORY_SCHEMA: string; TEST_AUTH_SCHEMA: string; TEST_API_SCHEMA: string; API_DB: D1Database };
const statements = (sql: string) => sql.split(";").map((s) => s.trim()).filter(Boolean);
let counter = 0;
const unique = (prefix: string) => `${prefix}-${++counter}-${crypto.randomUUID().slice(0, 8)}`;

type Person = { cookie: string; id: string; personal: string; email: string };
const call = (path: string, init: RequestInit = {}) => SELF.fetch(BASE + path, { redirect: "manual", ...init });
async function dash(who: { cookie: string }, method: string, path: string, body?: unknown) {
  const res = await call(`/api${path}`, { method, headers: { cookie: who.cookie, origin: BASE, "content-type": "application/json", "idempotency-key": unique("k") }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) as any };
}
async function signUp(name: string): Promise<Person> {
  const email = `${unique("p")}@example.test`;
  const res = await call("/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ email, password: "local-test-password-123", name }) });
  expect(res.status).toBe(200);
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  const me = await dash({ cookie }, "GET", "/v1/me");
  return { cookie, id: me.body.id, personal: me.body.org_id, email };
}
const verify = (who: Person) => e.DB.prepare(`UPDATE "user" SET emailVerified = 1 WHERE id = ?`).bind(who.id.slice("per_".length)).run();

beforeAll(async () => {
  for (const sql of statements(e.TEST_AUTH_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_DIRECTORY_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_API_SCHEMA)) await e.API_DB.prepare(sql).run();
});

/** A room of `owner`'s with `guest` in it through a person invitation, as an external member. */
async function roomWithExternalGuest(owner: Person, guest: Person) {
  const room = (await dash(owner, "POST", "/v1/workspaces", { name: "Hello World" })).body.id as string;
  const version = (await dash(owner, "GET", `/v1/workspaces/${room}`)).body.policy_version;
  const made = await dash(owner, "POST", `/v1/workspaces/${room}/invitations`, { policy_version: version, invitee: { kind: "person", email: guest.email } });
  expect(made.status, made.text).toBe(200);
  await verify(guest);
  const accepted = await dash(guest, "POST", "/v1/invitations/accept", { token: made.body.token, org_id: guest.personal });
  expect(accepted.status, accepted.text).toBe(200);
  return room;
}

describe("people's names on a room's members read", () => {
  it("names the people on each caller's own rows, an external member included, and nobody else", async () => {
    const [owner, guest, outsider] = [await signUp("Ada Owner"), await signUp("Long External"), await signUp("Nobody Outside")];
    const room = await roomWithExternalGuest(owner, guest);

    // The owner sees the external member's row, from another organization, with that person's own name, and the owner's
    // own name beside the `owner` ID the read holds.
    const owned = await dash(owner, "GET", `/v1/workspaces/${room}`);
    expect(owned.status, owned.text).toBe(200);
    const rows = owned.body.members as Record<string, unknown>[];
    expect(rows.map((row) => [row.principal_id, row.name])).toEqual([[guest.id, "Long External"]]);
    expect([owned.body.owner, owned.body.owner_name]).toEqual([owner.id, "Ada Owner"]);
    expect(rows.find((row) => row.principal_id === guest.id)?.org_id).toBe(guest.personal);

    // The guest sees only their own row, as the API decides, and so only their own name: the owner's isn't added.
    const seen = await dash(guest, "GET", `/v1/workspaces/${room}`);
    expect(seen.status, seen.text).toBe(200);
    expect((seen.body.members as Record<string, unknown>[]).map((row) => [row.principal_id, row.name])).toEqual([[guest.id, "Long External"]]);
    // Their read already names the owner by ID, so it names them too: the owner's name only, nothing more of theirs.
    expect([seen.body.owner, seen.body.owner_name]).toEqual([owner.id, "Ada Owner"]);

    // Someone outside gets the same not-found as before, with no name in it.
    const outside = await dash(outsider, "GET", `/v1/workspaces/${room}`);
    expect(outside.status).toBe(404);
    expect(outside.text).not.toMatch(/Ada Owner|Long External/);
    expect(outside.body).not.toHaveProperty("owner_name");
    expect(outside.body).not.toHaveProperty("members");
    expect(Object.keys(outside.body)).toEqual(["error"]);

    // Nothing else of anyone's account: no email, no image.
    for (const read of [owned, seen]) {
      expect(read.text).not.toContain("@example.test");
      for (const row of read.body.members as Record<string, unknown>[]) for (const key of ["email", "image", "emailVerified"]) expect(row).not.toHaveProperty(key);
    }
  });

  it("adds only `name` on person rows and `owner_name`, only from its own rows, and never a row", async () => {
    const named = await signUp("Grace Named");
    const unnamed = await signUp("Blank");
    await e.DB.prepare(`UPDATE "user" SET name = '  ' WHERE id = ?`).bind(unnamed.id.slice("per_".length)).run();
    const body = {
      id: "ws_x",
      owner: named.id,
      members: [
        { principal_id: named.id, kind: "person", org_id: "org_a", role: "admin" },
        { principal_id: unnamed.id, kind: "person", org_id: "org_b", role: "guest" },
        // An API value under this key is never passed on: only the gateway's own rows name anyone.
        { principal_id: "per_nosuchperson", kind: "person", org_id: "org_c", role: "guest", name: "Spoofed" },
        // An agent's row, even with a person-shaped ID, gets nothing.
        { principal_id: named.id, kind: "agent", org_id: "org_a", role: "member" },
      ],
    };
    const out = (await withMemberNames(e.DB, structuredClone(body))) as typeof body;
    expect(out).toEqual({
      ...body,
      owner_name: "Grace Named",
      members: [
        { ...body.members[0], name: "Grace Named" },
        body.members[1],
        { principal_id: "per_nosuchperson", kind: "person", org_id: "org_c", role: "guest" },
        body.members[3],
      ],
    });
    // A body with no member list or owner is left as it was.
    expect(await withMemberNames(e.DB, { id: "ws_x" })).toEqual({ id: "ws_x" });
    // An `owner_name` the API sent is dropped; an owner with no account row or a blank name gets none.
    expect(await withMemberNames(e.DB, { id: "ws_x", owner: "per_nosuchperson", owner_name: "Spoofed" })).toEqual({ id: "ws_x", owner: "per_nosuchperson" });
    expect(await withMemberNames(e.DB, { id: "ws_x", owner: unnamed.id, members: [] })).toEqual({ id: "ws_x", owner: unnamed.id, members: [] });
    // A failed lookup leaves both names out, and the rest of the read as it was.
    const failing = { prepare: () => { throw new Error("d1 down"); } } as unknown as D1Database;
    expect(await withMemberNames(failing, { id: "ws_x", owner: named.id, owner_name: "Spoofed", members: [{ principal_id: named.id, kind: "person", name: "Spoofed" }] })).toEqual({ id: "ws_x", owner: named.id, members: [{ principal_id: named.id, kind: "person" }] });
  });

  it("names who turned Ship off to the people the API tells, by their own name, and never a guest (issue 891)", async () => {
    const [owner, guest] = [await signUp("Elena Owner"), await signUp("Marco Guest")];
    const room = await roomWithExternalGuest(owner, guest);
    const on = await dash(owner, "GET", `/v1/workspaces/${room}`);
    expect([on.body.ship_enabled, on.body.ship_locked, on.body.ship_off_by]).toEqual([true, false, null]);
    expect(on.body).not.toHaveProperty("ship_off_by_name");
    const off = await dash(owner, "PUT", `/v1/workspaces/${room}/ship`, { policy_version: on.body.policy_version, ship: false });
    expect(off.status, off.text).toBe(200);
    const owned = await dash(owner, "GET", `/v1/workspaces/${room}`);
    expect([owned.body.ship_enabled, owned.body.ship_off_by, owned.body.ship_off_by_name]).toEqual([false, owner.id, "Elena Owner"]);
    // The external guest reads that it's off, and not who turned it off.
    const seen = await dash(guest, "GET", `/v1/workspaces/${room}`);
    expect([seen.body.ship_enabled, seen.body.ship_off_by]).toEqual([false, null]);
    expect(seen.body).not.toHaveProperty("ship_off_by_name");
    // A name the API sent is dropped, and one is added only for a person ID the read holds.
    expect(await withMemberNames(e.DB, { id: "ws_x", ship_off_by: null, ship_off_by_name: "Spoofed" })).toEqual({ id: "ws_x", ship_off_by: null });
    expect(await withMemberNames(e.DB, { id: "ws_x", ship_off_by: owner.id })).toEqual({ id: "ws_x", ship_off_by: owner.id, ship_off_by_name: "Elena Owner" });
  });
});
