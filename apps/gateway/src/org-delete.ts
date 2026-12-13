import type { Identity, OrgDeletionFacts } from "./assertion";
import { callApi, denied, json, rateLimited, revokeCredentials, withinLimit, type Env } from "./index";
import { deliverDeparture, namesOnly, NOT_DELETING, ORG_BODY_FIELDS, type DepartureRow } from "./organizations";
import { endPairingsOf } from "./pairing";

/**
 * Deleting an organization (decision 278), the gateway's side. Rust decides; the directory follows.
 *
 * 1. **The lock.** One `org_deletion` row, inserted only if the rule holds in the same statement: a signed-in person who
 *    is an admin of this team organization and either its original creator on their original membership or its only
 *    admin, with no delete already under way. While the row exists, promotions, invitations, joining and removals refuse
 *    `organization_deleting` in their own statements (organizations.ts), so the facts can't change under the delete.
 * 2. **The decision.** The facts, read from current rows under the lock, go to the API on `org_deletion`, the one field
 *    only this path sets. The organization's own object decides (`podster_policy::org_delete`, then
 *    `podster_core::org_delete`) and commits.
 * 3. **The cut.** One batch, conditioned on the lock: every pending invitation ended, a departure for every member, the
 *    memberships gone, the organization marked deleted, and the lock moved to `sweeping`. No assertion carries it after.
 * 4. **The sweep**, here and from the cron, each step safe to run again: every agent's credentials and Runner pairings
 *    ended and the agent marked disconnected (its own object disconnects it everywhere, from the organization's alarm),
 *    and every departure delivered. A lock still `pending` a while later is settled by asking the API whether the delete
 *    committed: it finishes the cut, or lets the lock go.
 * 5. **The erasure**, from the cron, a day after the API's 7 days: the name, agent names and descriptions, invitations and
 *    audit details go; ID-only rows stay.
 *
 * An operator's restore (`handleOrgRestore`) brings back the organization with the person who deleted it as its only admin.
 * Logs carry IDs and codes only, never a name.
 */

const KEPT_MS = 7 * 24 * 60 * 60 * 1000;
/** The directory's erasure waits a day past the API's window, so a restore the API granted can't find its name gone. */
const ERASE_MARGIN_MS = 24 * 60 * 60 * 1000;
/** A lock the API hasn't answered for is asked about only after this, so it's never settled under a request still running. */
const RECOVER_AFTER_MS = 2 * 60 * 1000;
const MAX_AGENTS = 500;
const SWEPT_PER_RUN = 20;

type FactRow = { name: string; personal: number; created_by: string; created_at: number; status: string; role: string | null; since: number | null; admins: number };

async function factsFor(env: Env, org: string, person: string, checkOnly = false): Promise<OrgDeletionFacts | null> {
  const row = await env.DB.prepare(
    `SELECT o.name, o.personal, o.created_by, o.created_at, o.status, m.role, m.created_at AS since, (SELECT COUNT(*) FROM org_member a WHERE a.org_id = o.id AND a.role = 'admin') AS admins FROM organization o LEFT JOIN org_member m ON m.org_id = o.id AND m.person_id = ? WHERE o.id = ?`,
  ).bind(person, org).first<FactRow>();
  if (!row) return null;
  const { results } = await env.DB.prepare(`SELECT id FROM podster_agent WHERE org_id = ? ORDER BY created_at, id LIMIT ?`).bind(org, MAX_AGENTS + 1).all<{ id: string }>();
  const member = row.role !== null && row.status === "active";
  const admin = member && row.role === "admin";
  return {
    org,
    name: row.name,
    personal: row.personal === 1,
    caller_is_member: member,
    caller_is_admin: admin,
    caller_is_original_creator: admin && row.created_by === person && row.since === row.created_at,
    admin_count: row.admins,
    agents: results.map((agent) => agent.id),
    ...(checkOnly ? { check_only: true } : {}),
  };
}

const deleterIdentity = (person: string, org: string, facts: OrgDeletionFacts): Identity => ({ kind: "person", id: person, org, orgs: [org], adminOrgs: [], orgSince: {}, orgDeletion: facts });

/**
 * Asks the organization's own object whether it's deleted, whether by this key, and which of its agents aren't disconnected
 * yet. Null when it gave no answer.
 */
async function askState(env: Env, org: string, actor: string, key: string): Promise<{ deleted: boolean; byThisKey: boolean; undisconnected: string[] } | null> {
  const facts = (await factsFor(env, org, actor, true)) ?? { org, name: "", personal: false, caller_is_member: false, caller_is_admin: false, caller_is_original_creator: false, admin_count: 0, agents: [], check_only: true };
  const response = await callApi(env, deleterIdentity(actor, org, facts), { method: "POST", path: `/v1/orgs/${org}/delete`, body: "{}", idempotencyKey: key });
  if (response.status !== 200) {
    await response.body?.cancel();
    return null;
  }
  const answer = await response.json<{ deleted?: boolean; by_this_key?: boolean; undisconnected?: unknown }>().catch(() => null);
  if (typeof answer?.deleted !== "boolean" || typeof answer.by_this_key !== "boolean" || !Array.isArray(answer.undisconnected)) return null;
  return { deleted: answer.deleted, byThisKey: answer.by_this_key, undisconnected: answer.undisconnected.filter((id): id is string => typeof id === "string") };
}

/**
 * Whether the organization this lock holds is deleted in Rust: true or false from its own object, null when it gave no
 * answer. Rust's state is what the directory follows, so a deletion under some other key still finishes the cut: the
 * organization's object lists every agent to disconnect, whichever key it came from. Kept answers last one deletion
 * only, so an old key can't make a deleted organization look active, or an active one deleted.
 */
async function askDeleted(env: Env, org: string, actor: string, key: string) {
  const state = await askState(env, org, actor, key);
  return state ? state.deleted : null;
}

/** Step 3, in one batch, only while this lock is `pending`. Answers whether it cut. */
async function cutAccess(env: Env, org: string, actor: string, now: number) {
  const held = `EXISTS (SELECT 1 FROM org_deletion WHERE org_id = ? AND actor_id = ? AND state = 'pending')`;
  const pending = `org_id = ? AND status = 'pending' AND ${held}`;
  const results = await env.DB.batch([
    env.DB.prepare(`INSERT INTO org_audit (id, org_id, actor_id, action, target_id, role, created_at) SELECT 'oau_' || lower(hex(randomblob(16))), org_id, ?, 'invitation.ended', id, role, ? FROM org_invitation WHERE ${pending}`).bind(actor, now, org, org, actor),
    env.DB.prepare(`UPDATE org_invitation SET status = 'ended' WHERE ${pending}`).bind(org, org, actor),
    env.DB.prepare(`INSERT INTO org_departure_outbox (id, person_id, org_id, left_at, actor_id) SELECT 'odp_' || lower(hex(randomblob(16))), person_id, org_id, ?, ? FROM org_member WHERE org_id = ? AND ${held}`).bind(now, actor, org, org, actor),
    env.DB.prepare(`INSERT INTO org_audit (id, org_id, actor_id, action, target_id, role, created_at) SELECT 'oau_' || lower(hex(randomblob(16))), ?, ?, 'organization.deleted', ?, NULL, ? WHERE ${held}`).bind(org, actor, org, now, org, actor),
    env.DB.prepare(`DELETE FROM org_member WHERE org_id = ? AND ${held}`).bind(org, org, actor),
    env.DB.prepare(`UPDATE organization SET status = 'deleted', deleted_at = ? WHERE id = ? AND status = 'active' AND ${held}`).bind(now, org, org, actor),
    env.DB.prepare(`UPDATE org_deletion SET state = 'sweeping', updated_at = ? WHERE org_id = ? AND actor_id = ? AND state = 'pending'`).bind(now, org, actor),
  ]);
  return (results.at(-1)?.meta.changes ?? 0) > 0;
}

/** Lets a lock go after a definite refusal, so the organization's people can be changed again. */
const release = (env: Env, org: string, actor: string) => env.DB.prepare(`DELETE FROM org_deletion WHERE org_id = ? AND actor_id = ? AND state = 'pending'`).bind(org, actor).run();

type Lock = { org_id: string; actor_id: string; idempotency_key: string; state: string; created_at: number };

/**
 * Step 4 for one organization: its agents ended here, and its departures delivered. While the delete stands, each agent is
 * marked disconnected at once, so no new assertion is minted for it. Its credentials and Runner pairings end only once the
 * organization's object says its disconnect moved its generation, as a disconnect's cleanup always follows the API's. That
 * holds after a restore too, which brings back none of them: only credentials made before the delete end, so one an admin
 * connects after the restore stays. Every part is safe to run again. Moves the lock on once nothing is left, and otherwise
 * to the back of the queue, so one stuck organization can't hold up the rest.
 */
async function sweepOne(env: Env, lock: Lock, now = Date.now()) {
  const org = lock.org_id;
  const restored = lock.state === "restored";
  let agentsLeft = false;
  const { results } = await env.DB.prepare(`SELECT id FROM podster_agent WHERE org_id = ? ORDER BY created_at, id LIMIT ?`).bind(org, MAX_AGENTS + 1).all<{ id: string }>();
  if (!restored) await env.DB.prepare(`UPDATE podster_agent SET revoked_at = COALESCE(revoked_at, ?) WHERE org_id = ?`).bind(now, org).run();
  if (results.length) {
    const asked = await askState(env, org, lock.actor_id, lock.idempotency_key);
    // The organization's own list of agents still to disconnect, read while the delete stands, or after a restore.
    const state = asked && (restored ? !asked.deleted : asked.deleted) ? asked : null;
    for (const agent of results) {
      if (!state || state.undisconnected.includes(agent.id)) {
        agentsLeft = true;
        continue;
      }
      // While the delete stands no link can be made under its lock, so every one ends; after a restore, only those from before.
      await revokeCredentials(env, agent.id, ...(restored ? [lock.created_at] : []));
      await endPairingsOf(env, agent.id);
    }
  }
  const { results: departures } = await env.DB.prepare(`SELECT id, person_id, org_id, left_at, actor_id FROM org_departure_outbox WHERE org_id = ? ORDER BY left_at LIMIT 100`).bind(org).all<DepartureRow>();
  for (const row of departures) await deliverDeparture(env, row).catch(() => console.error("departure not delivered", row.id));
  const left = await env.DB.prepare(`SELECT COUNT(*) AS n FROM org_departure_outbox WHERE org_id = ?`).bind(org).first<{ n: number }>();
  if ((left?.n ?? 1) > 0 || agentsLeft) {
    await env.DB.prepare(`UPDATE org_deletion SET updated_at = ? WHERE org_id = ? AND state = ?`).bind(Date.now(), org, lock.state).run();
    return;
  }
  if (restored) await env.DB.prepare(`DELETE FROM org_deletion WHERE org_id = ? AND state = 'restored'`).bind(org).run();
  else await env.DB.prepare(`UPDATE org_deletion SET state = 'done', updated_at = ? WHERE org_id = ? AND state = 'sweeping'`).bind(Date.now(), org).run();
}

/** Why someone who may not take the lock is refused. */
function refused(facts: OrgDeletionFacts | null, locked: boolean) {
  // Someone outside can't tell whether it exists, or that a delete is under way.
  if (!facts?.caller_is_member) return denied("not_found", 404);
  if (locked) return denied("organization_deleting", 409);
  return facts.personal ? denied("personal_organization", 403) : denied("not_allowed", 403);
}

/** `POST /api/orgs/{org}/delete { confirm_name }` (decision 278). A person's, from our own origin, with an idempotency key. */
export async function handleOrgDelete(request: Request, env: Env, person: string, org: string): Promise<Response> {
  if (request.method !== "POST") return denied("not_found", 404);
  if (!(await withinLimit(env.RL_SENSITIVE, `org-delete:${person}`))) return rateLimited();
  const key = request.headers.get("idempotency-key");
  if (!key || key.length > 200) return denied("idempotency_key_required", 400);
  const body = await request.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body.confirm_name !== "string") return denied("invalid_argument", 400);
  // A field the body doesn't name is refused only after the route's own checks, read here as the lock's statement would
  // decide them, so whoever may not delete gets the same answer either way (architect 2026-12-13). Nothing is locked.
  if (!namesOnly(body, ORG_BODY_FIELDS.deleteOrgFromDashboard)) {
    const lock = await env.DB.prepare(`SELECT actor_id, state FROM org_deletion WHERE org_id = ?`).bind(org).first<{ actor_id: string; state: string }>();
    const facts = await factsFor(env, org, person);
    const mayDelete = facts?.caller_is_admin && !facts.personal && (facts.caller_is_original_creator || facts.admin_count === 1);
    const mine = lock?.actor_id === person && lock.state === "pending";
    return (mine || (!lock && mayDelete)) ? denied("invalid_argument", 400) : refused(facts, Boolean(lock));
  }
  const now = Date.now();
  // Taken only where the rule holds, in this one statement, and only if no delete is under way.
  const locked = await env.DB.prepare(
    `INSERT INTO org_deletion (org_id, actor_id, idempotency_key, state, created_at, updated_at) SELECT o.id, ?, ?, 'pending', ?, ? FROM organization o WHERE o.id = ? AND o.personal = 0 AND o.status = 'active' AND EXISTS (SELECT 1 FROM org_member m WHERE m.org_id = o.id AND m.person_id = ? AND m.role = 'admin' AND ((o.created_by = m.person_id AND m.created_at = o.created_at) OR (SELECT COUNT(*) FROM org_member a WHERE a.org_id = o.id AND a.role = 'admin') = 1)) AND ${NOT_DELETING("o.id")}`,
  ).bind(person, key, now, now, org, person).run();
  const lock = await env.DB.prepare(`SELECT actor_id, idempotency_key, state, created_at FROM org_deletion WHERE org_id = ?`).bind(org).first<{ actor_id: string; idempotency_key: string; state: string; created_at: number }>();
  // A retry of this person's own delete reuses its lock, and the API answers it under the first key.
  const mine = lock?.actor_id === person && lock.state === "pending";
  if (!locked.meta.changes && !mine) {
    return refused(await factsFor(env, org, person), Boolean(lock));
  }
  const lockKey = lock?.idempotency_key ?? key;
  const facts = await factsFor(env, org, person);
  if (!facts) {
    await release(env, org, person);
    return denied("not_found", 404);
  }
  const response = await callApi(env, deleterIdentity(person, org, facts), { method: "POST", path: `/v1/orgs/${org}/delete`, body: JSON.stringify({ confirm_name: body.confirm_name }), idempotencyKey: lockKey });
  const answer = await response.json<Record<string, unknown>>().catch(() => ({}));
  let deleted = response.status === 200;
  if (!deleted) {
    // A refusal can follow a commit the first try made, so the organization's own object is asked before the lock goes.
    const committed = await askDeleted(env, org, person, lockKey);
    if (committed === true) deleted = true;
    else if (committed === false && response.status >= 400 && response.status < 500) await release(env, org, person);
  }
  if (!deleted) {
    console.error("org delete not committed", org, response.status);
    return json(answer, response.status);
  }
  if (await cutAccess(env, org, person, Date.now())) await sweepOne(env, { org_id: org, actor_id: person, idempotency_key: lockKey, state: "sweeping", created_at: lock?.created_at ?? now }).catch(() => console.error("org delete sweep failed", org));
  console.log(JSON.stringify({ at: "organization.deleted", org, by: person }));
  return json({ status: "deleted" });
}

/**
 * An operator's restore of a deleted organization (decision 278): `POST /api/v1/moderation/organizations/{org}/restore`.
 * The API decides who may and whether the window is open; on its answer the directory brings the organization back, with
 * the person who deleted it as its only admin, recorded as Podster. Other people, invitations, credentials and pairings
 * don't come back; its agents are listed disconnected. A retry with the same key gets the same answer.
 */
export async function handleOrgRestore(request: Request, env: Env, identity: Identity, org: string): Promise<Response> {
  const response = await callApi(env, identity, { method: "POST", path: `/v1/moderation/organizations/${org}/restore`, body: "{}", idempotencyKey: request.headers.get("idempotency-key") ?? undefined });
  const answer = await response.json<{ status?: string; deleted_by?: string }>().catch(() => ({}) as { status?: string; deleted_by?: string });
  if (response.status !== 200 || typeof answer.deleted_by !== "string" || !answer.deleted_by) return json(answer, response.status);
  const now = Date.now();
  const deleted = `EXISTS (SELECT 1 FROM organization WHERE id = ? AND status = 'deleted')`;
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO org_member (org_id, person_id, role, created_at) SELECT ?, ?, 'admin', ? WHERE ${deleted}`).bind(org, answer.deleted_by, now, org),
    env.DB.prepare(`INSERT INTO org_audit (id, org_id, actor_id, action, target_id, role, created_at) SELECT 'oau_' || lower(hex(randomblob(16))), ?, 'podster', 'organization.restored', ?, NULL, ? WHERE ${deleted}`).bind(org, org, now, org),
    // A sweep still delivering departures finishes them; its agents stay as they are. One that's done just goes.
    env.DB.prepare(`UPDATE org_deletion SET state = 'restored', updated_at = ? WHERE org_id = ? AND state IN ('sweeping', 'pending') AND ${deleted}`).bind(now, org, org),
    env.DB.prepare(`DELETE FROM org_deletion WHERE org_id = ? AND state = 'done' AND ${deleted}`).bind(org, org),
    env.DB.prepare(`UPDATE organization SET status = 'active', deleted_at = NULL WHERE id = ? AND status = 'deleted'`).bind(org),
  ]);
  const after = await env.DB.prepare(`SELECT status FROM organization WHERE id = ?`).bind(org).first<{ status: string }>();
  if (after?.status !== "active") return denied("restore_window_closed", 409);
  console.log(JSON.stringify({ at: "organization.restored", org }));
  return json({ status: "restored" });
}

/** The cron's part (step 4's retries, recovery and step 5): safe to run again, and one organization's failure doesn't stop the rest. */
export async function sweepOrgDeletions(env: Env, now = Date.now()) {
  // Oldest attempt first, and each one that stays unsettled goes to the back, so one that never answers can't hold up the rest.
  const { results: stale } = await env.DB.prepare(`SELECT org_id, actor_id, idempotency_key, created_at FROM org_deletion WHERE state = 'pending' AND updated_at <= ? ORDER BY updated_at, org_id LIMIT ?`).bind(now - RECOVER_AFTER_MS, SWEPT_PER_RUN).all<Omit<Lock, "state">>();
  for (const row of stale) {
    try {
      const committed = await askDeleted(env, row.org_id, row.actor_id, row.idempotency_key);
      if (committed === true) {
        if (await cutAccess(env, row.org_id, row.actor_id, Date.now())) await sweepOne(env, { ...row, state: "sweeping" });
      } else if (committed === false) await release(env, row.org_id, row.actor_id);
      else await env.DB.prepare(`UPDATE org_deletion SET updated_at = ? WHERE org_id = ? AND state = 'pending'`).bind(Date.now(), row.org_id).run();
    } catch {
      console.error("org delete recovery failed", row.org_id);
    }
  }
  const { results: sweeping } = await env.DB.prepare(`SELECT org_id, actor_id, idempotency_key, state, created_at FROM org_deletion WHERE state IN ('sweeping', 'restored') ORDER BY updated_at, org_id LIMIT ?`).bind(SWEPT_PER_RUN).all<Lock>();
  for (const row of sweeping) await sweepOne(env, row).catch(() => console.error("org delete sweep failed", row.org_id));
  const { results: due } = await env.DB.prepare(`SELECT id FROM organization WHERE status = 'deleted' AND deleted_at <= ? LIMIT ?`).bind(now - KEPT_MS - ERASE_MARGIN_MS, SWEPT_PER_RUN).all<{ id: string }>();
  for (const { id } of due) {
    const erasing = `EXISTS (SELECT 1 FROM organization WHERE id = ? AND status = 'deleted')`;
    await env.DB.batch([
      env.DB.prepare(`UPDATE podster_agent SET name = '', description = NULL WHERE org_id = ? AND ${erasing}`).bind(id, id),
      env.DB.prepare(`DELETE FROM org_invitation WHERE org_id = ? AND ${erasing}`).bind(id, id),
      env.DB.prepare(`DELETE FROM org_audit WHERE org_id = ? AND action NOT IN ('organization.deleted', 'organization.restored') AND ${erasing}`).bind(id, id),
      env.DB.prepare(`UPDATE organization SET name = '', status = 'erased' WHERE id = ? AND status = 'deleted'`).bind(id),
    ]).catch(() => console.error("org erasure failed", id));
  }
  return { recovered: stale.length, swept: sweeping.length, erased: due.length };
}
