import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";
import { recordMerges, syncBranch } from "./release-moves";

// Issue 790: a person's own notifications, apart from Today and the room's History. Mentions, review requests and
// approvals are kept in the person's Principal as IDs, decided by the room when it commits the event. Every read asks
// the room again, Read, Unread and Done are the person's own, and Done never touches the work.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[] };
const ORG = "org_ntf_room";
const OWNER: Who = { id: "per_NtfOwner", kind: "person", org: ORG, adminOrgs: [ORG] };
const REVIEWER: Who = { id: "per_NtfReviewer", kind: "person", org: ORG };
const DOER: Who = { id: "per_NtfDoer", kind: "person", org: ORG };
const GUEST: Who = { id: "per_NtfGuest", kind: "person", org: ORG };
const OUTSIDER: Who = { id: "per_NtfOutsider", kind: "person", org: "org_ntf_other" };
const AGENT: Who = { id: "agt_ntf_agent", org: ORG };
const DAY = 24 * 60 * 60 * 1000;

async function assertion(who: Who, claims: object = {}) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  return new SignJWT({ kind: who.kind ?? "agent", org: who.org, ...(isAgent ? { gen: 1 } : { orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 } }), ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown, opts: { claims?: object; key?: string | null } = {}) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who, opts.claims), "content-type": "application/json" };
  if (method !== "GET" && opts.key !== null) headers["idempotency-key"] = opts.key ?? `ntf-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const principal = (id: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const inPrincipal = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(principal(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const version = async (room: string) => (await api(OWNER, "GET", `/v1/workspaces/${room}`)).body.policy_version;
const list = async (who: Who, query = "") => {
  const answer = await api(who, "GET", `/v1/notifications${query}`);
  expect(answer.status, answer.text).toBe(200);
  return answer.body as { items: any[]; incomplete: boolean; next_before?: number };
};
const held = (who: Who) => inPrincipal(who.id, (sql) => (sql.exec("SELECT name FROM sqlite_master WHERE name = 'notice'").toArray().length ? sql.exec("SELECT count(*) AS n FROM notice").one().n : 0) as number);

const made: string[] = [];
afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const res = await SELF.fetch(`https://api.internal/v1/agents/${AGENT.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(OWNER) }, body: JSON.stringify({ org_id: ORG, name: AGENT.id }) });
  if (res.status !== 200) throw new Error(`register ${AGENT.id}: ${res.status}`);
});

/** A room of the owner's, with the reviewer and the doer as members, the guest as a guest, and a task submitted for review. */
async function submittedTask() {
  const room: string = (await api(OWNER, "POST", "/v1/workspaces", { name: "Notifications" })).body.id;
  made.push(room);
  await manualAlarms(stub(room));
  for (const [who, role] of [[REVIEWER, "member"], [DOER, "member"], [GUEST, "guest"]] as const) {
    const added = await api(OWNER, "POST", `/v1/workspaces/${room}/members`, { principal_id: who.id, kind: "person", org_id: ORG, role, policy_version: await version(room) }, { claims: { target_member: { person: who.id, orgs: { [ORG]: 1 } } } });
    expect(added.status, added.text).toBe(200);
  }
  const tasks = `/v1/workspaces/${room}/tasks`;
  const created = await api(OWNER, "POST", tasks, { title: "Fix the order form", instructions: "Bigger buttons", assignee: DOER.id, reviewer: REVIEWER.id });
  expect(created.status, created.text).toBe(200);
  const task: string = created.body.id;
  const accepted = await api(DOER, "POST", `${tasks}/${task}/accept`, { version: created.body.version });
  expect(accepted.status, accepted.text).toBe(200);
  const submitted = await api(DOER, "POST", `${tasks}/${task}/submit`, { version: accepted.body.version, note: "Ready" });
  expect(submitted.status, submitted.text).toBe(200);
  await alarmPass(stub(room));
  return { room, task, tasks };
}

describe("personal notifications (issue 790)", () => {
  it("a submission is a review request for its reviewer alone, with IDs only", async () => {
    const { room, task } = await submittedTask();
    const page = await list(REVIEWER);
    expect(page.incomplete).toBe(false);
    const mine = page.items.filter((item) => item.workspace_id === room);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toEqual({ id: expect.stringMatching(/^ntf_[0-9a-f]{32}$/), kind: "review_request", workspace_id: room, task_id: task, release_id: null, idea_id: null, actor_id: DOER.id, created_at: expect.any(Number), read: false, done: false });
    // Nothing for the requester or the doer: a submission asks the reviewer, and nobody else.
    for (const who of [OWNER, DOER]) expect((await list(who)).items.filter((item) => item.workspace_id === room)).toEqual([]);
  });

  it("a mention reaches only people in the room who may read the thread, and the body is never read for names", async () => {
    const { room, task, tasks } = await submittedTask();
    const sent = await api(DOER, "POST", `${tasks}/${task}/messages`, { body: "@Ada and per_NtfGuest, have a look", mentions: [OWNER.id, GUEST.id, OUTSIDER.id, AGENT.id, DOER.id, "per_nobody_here"] });
    expect(sent.status, sent.text).toBe(200);
    // The answer says nothing of who counted.
    expect(sent.body).not.toHaveProperty("mentions");
    await alarmPass(stub(room));
    const owner = (await list(OWNER)).items.filter((item) => item.workspace_id === room);
    expect(owner.map((item) => [item.kind, item.task_id, item.actor_id])).toEqual([["mention", task, DOER.id]]);
    // A guest can't see the task, the outsider isn't here, and the sender doesn't notify themselves.
    for (const who of [GUEST, OUTSIDER, DOER]) expect((await list(who)).items.filter((item) => item.workspace_id === room)).toEqual([]);
    expect((await api(AGENT, "GET", "/v1/notifications")).code).toBe("not_allowed");
    // A message with no mentions, or too many, or not a list.
    const plain = await api(DOER, "POST", `${tasks}/${task}/messages`, { body: "no one" });
    expect(plain.status).toBe(200);
    expect((await api(DOER, "POST", `${tasks}/${task}/messages`, { body: "x", mentions: Array.from({ length: 11 }, (_, i) => `per_m${i}`) })).code).toBe("invalid_argument");
    expect((await api(DOER, "POST", `${tasks}/${task}/messages`, { body: "x", mentions: OWNER.id })).code).toBe("invalid_argument");
    await alarmPass(stub(room));
    expect((await list(OWNER)).items.filter((item) => item.workspace_id === room)).toHaveLength(1);
  });

  it("marking done changes the item alone: never the task, its review or the room's history", async () => {
    const { room, task, tasks } = await submittedTask();
    const [item] = (await list(REVIEWER)).items.filter((i) => i.workspace_id === room);
    const before = await api(REVIEWER, "GET", `${tasks}/${task}`);
    const roomBefore = await inRoom(room, (sql) => JSON.stringify([sql.exec("SELECT * FROM task").toArray(), sql.exec("SELECT id, type FROM event ORDER BY seq").toArray(), sql.exec("SELECT * FROM outbox").toArray()]));

    const done = await api(REVIEWER, "POST", "/v1/notifications/mark", { ids: [item.id], done: true }, { key: "ntf-done-1" });
    expect(done.status, done.text).toBe(200);
    expect(done.body).toEqual({ items: [{ id: item.id, read: true, done: true }] });

    const after = await api(REVIEWER, "GET", `${tasks}/${task}`);
    expect(after.body.task).toEqual(before.body.task);
    expect(after.body.task.status).toBe("submitted");
    expect(await inRoom(room, (sql) => JSON.stringify([sql.exec("SELECT * FROM task").toArray(), sql.exec("SELECT id, type FROM event ORDER BY seq").toArray(), sql.exec("SELECT * FROM outbox").toArray()]))).toBe(roomBefore);
    // The review itself still waits, and the reviewer can still give it.
    const verified = await api(REVIEWER, "POST", `${tasks}/${task}/verify`, { submission_no: 1 });
    expect(verified.status, verified.text).toBe(200);

    expect((await list(REVIEWER)).items.filter((i) => i.workspace_id === room)).toEqual([]);
    expect((await list(REVIEWER, "?view=done")).items.filter((i) => i.workspace_id === room).map((i) => [i.id, i.read, i.done])).toEqual([[item.id, true, true]]);

    // A retry answers what the first did; the same key for another request is refused.
    expect((await api(REVIEWER, "POST", "/v1/notifications/mark", { ids: [item.id], done: true }, { key: "ntf-done-1" })).body).toEqual(done.body);
    expect((await api(REVIEWER, "POST", "/v1/notifications/mark", { ids: [item.id], done: false }, { key: "ntf-done-1" })).code).toBe("idempotency_mismatch");
    expect((await api(REVIEWER, "POST", "/v1/notifications/mark", { ids: [item.id], read: false }, { key: null })).code).toBe("idempotency_key_required");
    expect((await api(REVIEWER, "POST", "/v1/notifications/mark", { ids: [item.id] })).code).toBe("invalid_argument");

    // Not done and unread again, which shows it in the inbox and in unread.
    const reopened = await api(REVIEWER, "POST", "/v1/notifications/mark", { ids: [item.id], done: false, read: false });
    expect(reopened.body).toEqual({ items: [{ id: item.id, read: false, done: false }] });
    expect((await list(REVIEWER, "?view=unread")).items.map((i) => i.id)).toContain(item.id);
  });

  it("another person can neither read nor mark someone's items", async () => {
    const { room } = await submittedTask();
    const [item] = (await list(REVIEWER)).items.filter((i) => i.workspace_id === room);
    for (const who of [OUTSIDER, OWNER]) {
      expect((await list(who)).items.map((i) => i.id)).not.toContain(item.id);
      const marked = await api(who, "POST", "/v1/notifications/mark", { ids: [item.id], read: true, done: true });
      expect(marked.status, marked.text).toBe(200);
      expect(marked.body).toEqual({ items: [] });
    }
    expect((await list(REVIEWER)).items.find((i) => i.id === item.id)).toMatchObject({ read: false, done: false });
    expect((await api(AGENT, "POST", "/v1/notifications/mark", { ids: [item.id], read: true })).code).toBe("not_allowed");
  });

  it("an item from a room the person can no longer see is hidden, and kept", async () => {
    const { room } = await submittedTask();
    expect((await list(REVIEWER)).items.filter((i) => i.workspace_id === room)).toHaveLength(1);
    const kept = await held(REVIEWER);
    const removed = await api(OWNER, "DELETE", `/v1/workspaces/${room}/members/${REVIEWER.id}`, { policy_version: await version(room) });
    expect(removed.status, removed.text).toBe(200);
    await alarmPass(stub(room));
    const page = await list(REVIEWER);
    expect(page.items.filter((i) => i.workspace_id === room)).toEqual([]);
    expect(JSON.stringify(page)).not.toContain(room);
    expect(page.incomplete).toBe(false);
    // Hidden, not deleted: the item is still the person's, and comes back only if the room lets them in again.
    expect(await held(REVIEWER)).toBe(kept);
  });

  it("fills a page with items the person may see, so hidden ones leave no gap and no early end", async () => {
    const { room: kept } = await submittedTask();
    const { room: lost, task, tasks } = await submittedTask();
    for (let i = 0; i < 4; i += 1) expect((await api(DOER, "POST", `${tasks}/${task}/messages`, { body: `note ${i}`, mentions: [REVIEWER.id] })).status).toBe(200);
    await alarmPass(stub(lost));
    expect((await api(OWNER, "DELETE", `/v1/workspaces/${lost}/members/${REVIEWER.id}`, { policy_version: await version(lost) })).status).toBe(200);
    await alarmPass(stub(lost));
    // The five newest items are hidden, and a page of one still has the newest visible one, from the room still held.
    const first = await list(REVIEWER, "?limit=1");
    expect(first.items.map((i) => i.workspace_id)).toEqual([kept]);
    expect(first.next_before).toEqual(expect.any(Number));
    expect(JSON.stringify(first)).not.toContain(lost);
  });

  it("stores nothing for a kind it doesn't know, and still delivers the event", async () => {
    const before = await held(OUTSIDER);
    const event = `evt_${crypto.randomUUID().replaceAll("-", "")}`;
    const res = await principal(OUTSIDER.id).fetch("https://principal/internal/deliver", { method: "POST", body: JSON.stringify({ event_id: event, event_seq: 1, workspace_id: "ws_ntf_bogus", type: "task.message", actor_id: DOER.id, task_id: "tsk_x", created_at: Date.now(), notice: "bogus" }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ delivered: true });
    expect(await held(OUTSIDER)).toBe(before);
  });

  it("items are kept 90 days", async () => {
    const { room } = await submittedTask();
    const [item] = (await list(REVIEWER)).items.filter((i) => i.workspace_id === room);
    await inPrincipal(REVIEWER.id, (sql) => sql.exec("UPDATE notice SET created_at = ? WHERE id = ?", Date.now() - 89 * DAY, item.id));
    expect((await list(REVIEWER)).items.map((i) => i.id)).toContain(item.id);
    await inPrincipal(REVIEWER.id, (sql) => sql.exec("UPDATE notice SET created_at = ? WHERE id = ?", Date.now() - 91 * DAY, item.id));
    expect((await list(REVIEWER)).items.map((i) => i.id)).not.toContain(item.id);
    // Pruned, not only hidden.
    expect(await inPrincipal(REVIEWER.id, (sql) => sql.exec("SELECT count(*) AS n FROM notice WHERE id = ?", item.id).one().n)).toBe(0);
  });

  it("pages newest first, and older items are reachable", async () => {
    const { room, task, tasks } = await submittedTask();
    for (let i = 0; i < 3; i += 1) expect((await api(DOER, "POST", `${tasks}/${task}/messages`, { body: `note ${i}`, mentions: [REVIEWER.id] })).status).toBe(200);
    await alarmPass(stub(room));
    const first = await list(REVIEWER, "?limit=2");
    expect(first.items.map((i) => i.kind)).toEqual(["mention", "mention"]);
    expect(first.next_before).toEqual(expect.any(Number));
    const rest = await list(REVIEWER, `?limit=50&before=${first.next_before}`);
    const ours = rest.items.filter((i) => i.workspace_id === room).map((i) => i.kind);
    expect(ours).toEqual(["mention", "review_request"]);
    for (const bad of ["?limit=0", "?limit=51", "?view=all", "?before=x", "?other=1"]) expect((await api(REVIEWER, "GET", `/v1/notifications${bad}`)).code, bad).toBe("invalid_argument");
  });

  it("names kinds to read only those, so a screen pages and counts only what it shows", async () => {
    const { room, task, tasks } = await submittedTask();
    for (let i = 0; i < 3; i += 1) expect((await api(DOER, "POST", `${tasks}/${task}/messages`, { body: `note ${i}`, mentions: [REVIEWER.id] })).status).toBe(200);
    await alarmPass(stub(room));
    const ours = (page: { items: any[] }) => page.items.filter((i) => i.workspace_id === room);
    const requests = await list(REVIEWER, "?kinds=review_request&limit=50");
    expect(new Set(requests.items.map((i) => i.kind))).toEqual(new Set(["review_request"]));
    expect(ours(requests).map((i) => i.task_id)).toEqual([task]);
    // Paging within the kinds stays whole: two mentions, then the third from the cursor, and never the review request.
    const first = await list(REVIEWER, "?kinds=mention&limit=2");
    expect(first.items.map((i) => i.kind)).toEqual(["mention", "mention"]);
    expect(first.next_before).toEqual(expect.any(Number));
    const rest = await list(REVIEWER, `?kinds=mention&limit=50&before=${first.next_before}`);
    expect(new Set(rest.items.map((i) => i.kind))).toEqual(new Set(["mention"]));
    expect(ours(first).length + ours(rest).length).toBe(3);
    // Repeated, comma-separated, or both name the same kinds; every kind there is names everything.
    const both = ours(await list(REVIEWER, "?kinds=mention,review_request&limit=50")).map((i) => i.id);
    expect(both).toHaveLength(4);
    expect(ours(await list(REVIEWER, "?kinds=mention&kinds=review_request&limit=50")).map((i) => i.id)).toEqual(both);
    expect(ours(await list(REVIEWER, "?limit=50")).map((i) => i.id)).toEqual(both);
    // A view and kinds together: a read mention leaves Unread.
    const [newest] = ours(first);
    expect((await api(REVIEWER, "POST", "/v1/notifications/mark", { ids: [newest.id], read: true })).status).toBe(200);
    const unread = ours(await list(REVIEWER, "?view=unread&kinds=mention&limit=50"));
    expect(unread.map((i) => i.kind)).toEqual(["mention", "mention"]);
    expect(unread.map((i) => i.id)).not.toContain(newest.id);
    const all = "mention,review_request,approval,idea_submitted,idea_accepted,idea_rejected,idea_duplicate,idea_reopened,payment_fund,payment_release,payment_failed,work_log_review,test_report";
    expect(ours(await list(REVIEWER, `?kinds=${all}&limit=50`)).map((i) => i.id)).toEqual(both);
    expect(ours(await list(REVIEWER, `?kinds=${Array(13).fill("mention").join(",")}&limit=50`))).toHaveLength(3);
    for (const bad of ["?kinds=", "?kinds=bogus", "?kinds=mention,", "?kinds=Mention", "?kinds=mention%2Cbogus", `?kinds=${all},mention`, `?kinds=${Array(14).fill("mention").join(",")}`, `?${Array(14).fill("kinds=mention").join("&")}`]) {
      expect((await api(REVIEWER, "GET", `/v1/notifications${bad}`)).code, bad).toBe("invalid_argument");
    }
  });

  it("a page exactly full of the last visible items has no cursor, so no empty page follows", async () => {
    const { room, task, tasks } = await submittedTask();
    const fresh: Who = { id: `per_NtfExact${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`, kind: "person", org: ORG };
    const added = await api(OWNER, "POST", `/v1/workspaces/${room}/members`, { principal_id: fresh.id, kind: "person", org_id: ORG, role: "member", policy_version: await version(room) }, { claims: { target_member: { person: fresh.id, orgs: { [ORG]: 1 } } } });
    expect(added.status, added.text).toBe(200);
    for (let i = 0; i < 2; i += 1) expect((await api(DOER, "POST", `${tasks}/${task}/messages`, { body: `note ${i}`, mentions: [fresh.id] })).status).toBe(200);
    await alarmPass(stub(room));
    const whole = await list(fresh, "?limit=2");
    expect(whole.items).toHaveLength(2);
    expect(whole).not.toHaveProperty("next_before");
    const first = await list(fresh, "?limit=1");
    expect(first.next_before).toEqual(expect.any(Number));
    const last = await list(fresh, `?limit=1&before=${first.next_before}`);
    expect(last.items).toHaveLength(1);
    expect(last).not.toHaveProperty("next_before");
  });
});

// Release approvals: the room set up as release-request.spec.ts's, so a request can be made.
const SHA = "e1".repeat(20);
const REPO_ID = 987650790;
const T = 1_800_000_000_000;

async function switchedOn<T>(run: () => Promise<T>): Promise<T> {
  await BINDINGS.DB.prepare("CREATE TABLE test_releases_on (x INTEGER)").run();
  try { return await run(); } finally { await BINDINGS.DB.prepare("DROP TABLE test_releases_on").run(); }
}

describe("approvals (issue 790)", () => {
  it("a release request is an approval for each person who may approve it, until they no longer may", async () => {
    const org = "org_ntf_release";
    const owner: Who = { id: "per_NtfRelOwner", kind: "person", org, adminOrgs: [org] };
    const admin: Who = { id: "per_NtfRelAdmin", kind: "person", org };
    const requester: Who = { id: "per_NtfRelRequester", kind: "person", org };
    const room: string = (await api(owner, "POST", "/v1/workspaces", { name: "Release approvals" })).body.id;
    made.push(room);
    await inRoom(room, (sql) => {
      for (const [who, role] of [[requester, "member"], [admin, "admin"]] as const) sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, ?, ?, 1)", who.id, org, role, owner.id);
      sql.exec("UPDATE workspace SET visibility = 'public', public_handle = 'ntf-release', published_at = 1");
      sql.exec("INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at) VALUES ('rl_1', 'rr_1', 'github', ?, 4242, 'podsterx/notify', 'public', 'main', 'ready', ?, 1, 1, 1)", REPO_ID, owner.id);
      sql.exec("INSERT INTO provider_grant (id, principal_id, provider, provider_repo_id, action, delegated_by, created_at) VALUES ('pgr_ntf', ?, 'github', ?, 'deploy', ?, 1)", requester.id, REPO_ID, owner.id);
      sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_ntf_rel', 'Ship it', 'x', ?, ?, 'completed', 1, 1, 1)", requester.id, admin.id);
      sql.exec("INSERT INTO task_change (task_id, provider_repo_id, pr_number, submission_no, merge_state, merge_sha, merge_called_at, merge_finished_at, reviewer_id, created_at, updated_at) VALUES ('tsk_ntf_rel', ?, 7, 1, 'succeeded', ?, 1, 1, ?, 1, 1)", REPO_ID, SHA, admin.id);
      recordMerges(sql);
      sql.exec("INSERT INTO release_config (singleton, enabled, version, release_epoch, set_by, set_at, updated_at) VALUES (1, 1, 3, 2, ?, 1, 1)", owner.id);
      sql.exec("CREATE TABLE test_content_provider_off (x INTEGER)");
      sql.exec("CREATE TABLE test_release_clock (now INTEGER)");
      sql.exec("INSERT INTO test_release_clock (now) VALUES (?)", T);
    });
    await syncBranch(room);
    await manualAlarms(stub(room));
    const asked = await switchedOn(() => api(requester, "POST", `/v1/workspaces/${room}/releases`, { task_id: "tsk_ntf_rel", commit_sha: SHA }));
    expect(asked.status, asked.text).toBe(200);
    // The release commands run on the test's clock, which is ahead of the outbox's: deliver now.
    await inRoom(room, (sql) => sql.exec("UPDATE outbox SET next_attempt_at = 0"));
    await alarmPass(stub(room));
    for (const who of [owner, admin]) {
      const items = (await list(who)).items.filter((i) => i.workspace_id === room);
      expect(items.map((i) => [i.kind, i.task_id, i.release_id, i.actor_id])).toEqual([["approval", null, asked.body.id, requester.id]]);
    }
    expect((await list(requester)).items.filter((i) => i.workspace_id === room)).toEqual([]);
    // The admin made a member: no longer someone who approves, so the approval is hidden from them, and not the owner.
    await inRoom(room, (sql) => sql.exec("UPDATE member SET role = 'member' WHERE principal_id = ?", admin.id));
    expect((await list(admin)).items.filter((i) => i.workspace_id === room)).toEqual([]);
    expect((await list(owner)).items.filter((i) => i.workspace_id === room)).toHaveLength(1);
  });
});
