import { callApi, denied, json, newId, rateLimited, sha256Hex, withinLimit, type Env } from "./index";

/**
 * People in an organization. Organizations are the gateway's own directory, so these commands decide from its current
 * rows, never from anything the client sends, and each writes its state and audit entry in one atomic batch.
 */

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PENDING_INVITATIONS = 50;
const MAX_ORG_MEMBERS = 500;
const MAX_AUDIT_ROWS = 200;
const TOKEN_PREFIX = "oin_";
const ROLES = ["admin", "member"];

type Membership = { role: string; personal: number };

const membershipOf = (env: Env, org: string, person: string) =>
  env.DB.prepare(`SELECT m.role, o.personal FROM org_member m JOIN organization o ON o.id = m.org_id WHERE m.org_id = ? AND m.person_id = ?`).bind(org, person).first<Membership>();

/**
 * Whether no delete holds this organization's lock (decision 278): every statement that changes who's in it, or who
 * administers it, carries this, so a delete's facts can't change under it.
 */
export const NOT_DELETING = (orgColumn: string) => `NOT EXISTS (SELECT 1 FROM org_deletion d WHERE d.org_id = ${orgColumn})`;

/** Whether a delete holds this organization's lock now. A check before work that adds to it; the statements still decide. */
export const deletingNow = async (env: Pick<Env, "DB">, org: string) => (await env.DB.prepare(`SELECT 1 AS n FROM org_deletion WHERE org_id = ?`).bind(org).first()) !== null;

/** An invitation can be used while it's pending and unexpired. It ends for good when its creator stops being an admin. */
const LIVE = `i.status = 'pending' AND i.expires_at > ?`;

/**
 * Ends what `creator` invited, if `where` still holds. Goes in the same batch as the change that costs them their admin
 * role, so an invitation can't come back if they're promoted again.
 */
function endInvitationsOf(env: Env, org: string, actor: string, creator: string, where: string, binds: unknown[], now: number) {
  const pending = `org_id = ? AND created_by = ? AND status = 'pending' AND EXISTS (SELECT 1 FROM org_member m WHERE ${where})`;
  return [
    env.DB.prepare(`INSERT INTO org_audit (id, org_id, actor_id, action, target_id, role, created_at) SELECT 'oau_' || lower(hex(randomblob(16))), org_id, ?, 'invitation.ended', id, role, ? FROM org_invitation WHERE ${pending}`).bind(actor, now, org, creator, ...binds),
    env.DB.prepare(`UPDATE org_invitation SET status = 'ended' WHERE ${pending}`).bind(org, creator, ...binds),
  ];
}

const randomSecret = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");

function parseToken(token: unknown): { id: string; secret: string } | null {
  if (typeof token !== "string" || !token.startsWith(TOKEN_PREFIX) || token.length > 200) return null;
  const [id, secret, extra] = token.slice(TOKEN_PREFIX.length).split(".");
  return id && secret && extra === undefined ? { id: `${TOKEN_PREFIX}${id}`, secret } : null;
}

const bodyOf = (request: Request) => request.json<Record<string, unknown>>().catch(() => null);

/**
 * The fields each of the organization routes' bodies names (architect 2026-12-13): a field outside its list is refused
 * with `invalid_argument`, checked only after the route's own checks, so whoever may not act gets the answer they got
 * before. packages/contracts (org-bodies.mjs) checks these lists name exactly organizations.yaml's properties.
 */
export const ORG_BODY_FIELDS = {
  createOrganization: ["name"],
  changeOrgMemberRole: ["role"],
  createOrgInvitation: ["role"],
  previewOrgInvitation: ["token"],
  acceptOrgInvitation: ["token"],
  deleteOrgFromDashboard: ["confirm_name"],
} as const satisfies Record<string, readonly string[]>;

/** Whether a body names only fields on its route's list. No body, or one that isn't JSON, names none. */
export const namesOnly = (body: unknown, fields: readonly string[]) =>
  body === null || (typeof body === "object" && !Array.isArray(body) && Object.keys(body).every((field) => fields.includes(field)));

async function createInvitation(request: Request, env: Env, org: string, person: string) {
  const body = await bodyOf(request);
  if (!namesOnly(body, ORG_BODY_FIELDS.createOrgInvitation)) return denied("invalid_argument", 400);
  const role = body?.role ?? "member";
  if (typeof role !== "string" || !ROLES.includes(role)) return denied("invalid_argument", 400);
  const now = Date.now();
  const id = newId("oin");
  const secret = randomSecret();
  const expiresAt = now + INVITATION_TTL_MS;
  const [created] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO org_invitation (id, org_id, role, token_hash, expires_at, status, created_by, created_at) SELECT ?, ?, ?, ?, ?, 'pending', ?, ? WHERE (SELECT COUNT(*) FROM org_invitation WHERE org_id = ? AND status = 'pending' AND expires_at > ?) < ? AND EXISTS (SELECT 1 FROM org_member WHERE org_id = ? AND person_id = ? AND role = 'admin') AND ${NOT_DELETING("?")}`)
      .bind(id, org, role, await sha256Hex(secret), expiresAt, person, now, org, now, MAX_PENDING_INVITATIONS, org, person, org),
    env.DB.prepare(`INSERT INTO org_audit (id, org_id, actor_id, action, target_id, role, created_at) SELECT ?, ?, ?, 'invitation.created', id, role, ? FROM org_invitation WHERE id = ?`).bind(newId("oau"), org, person, now, id),
  ]);
  if (!created.meta.changes) {
    if (await deletingNow(env, org)) return denied("organization_deleting", 409);
    return (await membershipOf(env, org, person))?.role === "admin" ? denied("limit_exceeded", 409) : denied("not_allowed", 403);
  }
  // The token is shown once, and the admin sends the link themselves.
  return json({ id, token: `${id}.${secret}`, role, expires_at: expiresAt });
}

async function withdrawInvitation(env: Env, org: string, person: string, id: string) {
  // The audit entry comes first, on the same condition, so it can't describe a change that didn't happen.
  const [audited] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO org_audit (id, org_id, actor_id, action, target_id, role, created_at) SELECT ?, org_id, ?, 'invitation.withdrawn', id, role, ? FROM org_invitation WHERE id = ? AND org_id = ? AND status = 'pending'`).bind(newId("oau"), person, Date.now(), id, org),
    env.DB.prepare(`UPDATE org_invitation SET status = 'withdrawn' WHERE id = ? AND org_id = ? AND status = 'pending'`).bind(id, org),
  ]);
  return audited.meta.changes ? json({ id, status: "withdrawn" }) : denied("invitation_not_found", 404);
}

/** Refuses to leave an organization without an admin. The check is in the statement, so two at once can't both pass. */
const LEAVES_AN_ADMIN = `(m.role <> 'admin' OR (SELECT COUNT(*) FROM org_member a WHERE a.org_id = m.org_id AND a.role = 'admin') > 1)`;

const MAX_DEPARTURES_RETRIED = 50;

export type DepartureRow = { id: string; person_id: string; org_id: string; left_at: number; actor_id: string };

/**
 * Tells the API someone left, so their rooms can apply it. Only this assertion carries `departure`, so a dashboard
 * request can't claim one. The row stays until the API has taken it, so an outage can't lose a departure.
 */
export async function deliverDeparture(env: Env, row: DepartureRow) {
  const identity = { kind: "person" as const, id: row.actor_id, org: row.org_id, orgs: [], adminOrgs: [], orgSince: {}, departure: { person: row.person_id, org: row.org_id, left_at: row.left_at } };
  const response = await callApi(env, identity, { method: "POST", path: "/v1/org-departures", body: "{}" });
  await response.body?.cancel();
  if (response.status === 200) await env.DB.prepare(`DELETE FROM org_departure_outbox WHERE id = ?`).bind(row.id).run();
  else console.error("departure not delivered", row.id, response.status);
}

/** Run by the cron, for up to 50 of whatever the removal itself couldn't deliver, oldest first. One failure doesn't stop the rest. */
export async function retryDepartures(env: Env) {
  const { results } = await env.DB.prepare(`SELECT id, person_id, org_id, left_at, actor_id FROM org_departure_outbox ORDER BY left_at LIMIT ?`).bind(MAX_DEPARTURES_RETRIED).all<DepartureRow>();
  for (const row of results) await deliverDeparture(env, row).catch(() => console.error("departure not delivered", row.id));
  return results.length;
}

async function removeMember(env: Env, org: string, actor: string, target: string) {
  const where = `m.org_id = ? AND m.person_id = ? AND ${LEAVES_AN_ADMIN} AND ${NOT_DELETING("m.org_id")}`;
  const now = Date.now();
  const departure = newId("odp");
  const [recorded] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO org_departure_outbox (id, person_id, org_id, left_at, actor_id) SELECT ?, m.person_id, m.org_id, ?, ? FROM org_member m WHERE ${where}`).bind(departure, now, actor, org, target),
    env.DB.prepare(`INSERT INTO org_audit (id, org_id, actor_id, action, target_id, role, created_at) SELECT ?, m.org_id, ?, 'member.removed', m.person_id, m.role, ? FROM org_member m WHERE ${where}`).bind(newId("oau"), actor, now, org, target),
    ...endInvitationsOf(env, org, actor, target, where, [org, target], now),
    env.DB.prepare(`DELETE FROM org_member AS m WHERE ${where}`).bind(org, target),
  ]);
  if (recorded.meta.changes) {
    // Their authority ended with the delete. If this fails, a later cron run delivers it.
    await deliverDeparture(env, { id: departure, person_id: target, org_id: org, left_at: now, actor_id: actor }).catch(() => console.error("departure not delivered", departure));
    return json({ person_id: target, status: "removed" });
  }
  if (!(await membershipOf(env, org, target))) return denied("not_found", 404);
  return (await deletingNow(env, org)) ? denied("organization_deleting", 409) : denied("last_admin", 409);
}

async function changeRole(request: Request, env: Env, org: string, actor: string, target: string) {
  const body = await bodyOf(request);
  const role = body?.role;
  if (typeof role !== "string" || !ROLES.includes(role) || !namesOnly(body, ORG_BODY_FIELDS.changeOrgMemberRole)) return denied("invalid_argument", 400);
  const where = `m.org_id = ? AND m.person_id = ? AND m.role <> ? AND (? = 'admin' OR ${LEAVES_AN_ADMIN}) AND ${NOT_DELETING("m.org_id")}`;
  const now = Date.now();
  const [audited] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO org_audit (id, org_id, actor_id, action, target_id, role, created_at) SELECT ?, m.org_id, ?, 'member.role_changed', m.person_id, ?, ? FROM org_member m WHERE ${where}`).bind(newId("oau"), actor, role, now, org, target, role, role),
    ...(role === "admin" ? [] : endInvitationsOf(env, org, actor, target, where, [org, target, role, role], now)),
    env.DB.prepare(`UPDATE org_member AS m SET role = ? WHERE ${where}`).bind(role, org, target, role, role),
  ]);
  if (audited.meta.changes) return json({ person_id: target, role });
  const current = await membershipOf(env, org, target);
  if (!current) return denied("not_found", 404);
  if (current.role === role) return json({ person_id: target, role });
  return (await deletingNow(env, org)) ? denied("organization_deleting", 409) : denied("last_admin", 409);
}

const listMembers = async (env: Env, org: string) =>
  json({ members: (await env.DB.prepare(`SELECT m.person_id, m.role, m.created_at, u.name FROM org_member m LEFT JOIN "user" u ON u.id = substr(m.person_id, 5) WHERE m.org_id = ? ORDER BY m.created_at`).bind(org).all()).results });

const listInvitations = async (env: Env, org: string) =>
  json({ invitations: (await env.DB.prepare(`SELECT i.id, i.role, i.created_by, i.created_at, i.expires_at FROM org_invitation i WHERE i.org_id = ? AND ${LIVE} ORDER BY i.created_at DESC`).bind(org, Date.now()).all()).results });

const listAudit = async (env: Env, org: string) =>
  json({ entries: (await env.DB.prepare(`SELECT id, actor_id, action, target_id, role, created_at FROM org_audit WHERE org_id = ? ORDER BY created_at DESC LIMIT ?`).bind(org, MAX_AUDIT_ROWS).all()).results });

/** A live invitation for this token, or nothing. Every failure looks the same. */
async function liveInvitation(env: Env, token: unknown) {
  const parsed = parseToken(token);
  if (!parsed) return null;
  const row = await env.DB.prepare(`SELECT i.id, i.org_id, i.role, i.token_hash, i.expires_at, o.name AS org_name, u.name AS invited_by FROM org_invitation i JOIN organization o ON o.id = i.org_id LEFT JOIN "user" u ON u.id = substr(i.created_by, 5) WHERE i.id = ? AND ${LIVE}`)
    .bind(parsed.id, Date.now()).first<{ id: string; org_id: string; role: string; token_hash: string; expires_at: number; org_name: string; invited_by: string | null }>();
  return row && row.token_hash === (await sha256Hex(parsed.secret)) ? row : null;
}

async function previewInvitation(request: Request, env: Env) {
  const body = await bodyOf(request);
  const invitation = await liveInvitation(env, body?.token);
  if (!invitation) return denied("invitation_not_found", 404);
  // Only the link's holder gets this far, so a wrong or used link answers the same with or without another field.
  if (!namesOnly(body, ORG_BODY_FIELDS.previewOrgInvitation)) return denied("invalid_argument", 400);
  const { org_id, org_name, role, invited_by, expires_at } = invitation;
  return json({ org_id, org_name, role, invited_by, expires_at });
}

async function acceptInvitation(request: Request, env: Env, person: string) {
  const body = await bodyOf(request);
  const token = body?.token;
  const invitation = await liveInvitation(env, token);
  if (!invitation) return denied("invitation_not_found", 404);
  if (!namesOnly(body, ORG_BODY_FIELDS.acceptOrgInvitation)) return denied("invalid_argument", 400);
  // Someone already here keeps their role, and the link stays usable for the person it was meant for.
  if (await membershipOf(env, invitation.org_id, person)) return denied("already_member", 409);
  const now = Date.now();
  const [accepted] = await env.DB.batch([
    env.DB.prepare(`UPDATE org_invitation AS i SET status = 'accepted', accepted_by = ?, accepted_at = ? WHERE i.id = ? AND i.token_hash = ? AND ${LIVE} AND (SELECT COUNT(*) FROM org_member WHERE org_id = i.org_id) < ? AND NOT EXISTS (SELECT 1 FROM org_member x WHERE x.org_id = i.org_id AND x.person_id = ?) AND ${NOT_DELETING("i.org_id")}`)
      .bind(person, now, invitation.id, invitation.token_hash, now, MAX_ORG_MEMBERS, person),
    env.DB.prepare(`INSERT OR IGNORE INTO org_member (org_id, person_id, role, created_at) SELECT org_id, ?, role, ? FROM org_invitation WHERE id = ? AND status = 'accepted' AND accepted_by = ? AND accepted_at = ?`).bind(person, now, invitation.id, person, now),
    env.DB.prepare(`INSERT INTO org_audit (id, org_id, actor_id, action, target_id, role, created_at) SELECT ?, org_id, ?, 'member.joined', ?, role, ? FROM org_invitation WHERE id = ? AND status = 'accepted' AND accepted_by = ? AND accepted_at = ?`).bind(newId("oau"), person, person, now, invitation.id, person, now),
  ]);
  if (accepted.meta.changes) return json({ org_id: invitation.org_id, role: invitation.role });
  // They may have joined by another link just now, which leaves this one unused.
  if (await membershipOf(env, invitation.org_id, person)) return denied("already_member", 409);
  if (await deletingNow(env, invitation.org_id)) return denied("organization_deleting", 409);
  // Still usable means the organization is full. Otherwise someone else got there first, or it ended meanwhile.
  return (await liveInvitation(env, token)) ? denied("limit_exceeded", 409) : denied("invitation_not_found", 404);
}

/** The routes under `/api/orgs/{org}/` and `/api/org-invitations/`, or null if the path is neither. */
export async function handleOrgPeople(request: Request, env: Env, person: string, path: string): Promise<Response | null> {
  const token = path.match(/^\/api\/org-invitations\/(preview|accept)$/);
  const parts = path.match(/^\/api\/orgs\/(org_[\w-]+)\/(members|invitations|audit)(?:\/([\w-]+))?$/);
  if (!token && !parts) return null;
  const { method } = request;
  // Previewing and accepting check a token, so guessing counts the same as creating.
  if ((token || method !== "GET") && !(await withinLimit(env.RL_SENSITIVE, `org-people:${person}`))) return rateLimited();

  if (token) {
    if (method !== "POST") return denied("not_found", 404);
    return token[1] === "preview" ? previewInvitation(request, env) : acceptInvitation(request, env, person);
  }

  const [, org, resource, id] = parts!;
  const mine = await membershipOf(env, org, person);
  // Someone outside can't tell whether the organization exists.
  if (!mine) return denied("not_found", 404);
  const isAdmin = mine.role === "admin";

  if (resource === "members" && !id && method === "GET") return listMembers(env, org);
  // A person may leave an organization on their own. Everything else here is for its admins.
  const leaving = resource === "members" && method === "DELETE" && id === person;
  if (!isAdmin && !leaving) return denied("not_allowed", 403);
  if (resource === "invitations" && !id && method === "GET") return listInvitations(env, org);
  if (resource === "audit" && !id && method === "GET") return listAudit(env, org);
  if (method === "GET") return denied("not_found", 404);
  // A personal organization's only person is its owner, and nobody else can be added or take it over.
  if (mine.personal) return denied("personal_organization", 403);
  if (resource === "invitations" && !id && method === "POST") return createInvitation(request, env, org, person);
  if (resource === "invitations" && id && method === "DELETE") return withdrawInvitation(env, org, person, id);
  if (resource === "members" && id && method === "DELETE") return removeMember(env, org, person, id);
  if (resource === "members" && id && method === "PUT") return changeRole(request, env, org, person, id);
  return denied("not_found", 404);
}

/** The invitation's ID in a workroom invitation link, `inv_<room>.<invitation>.<secret>`, or nothing. */
const workroomInvitationId = (token: unknown) => {
  const parts = typeof token === "string" && token.startsWith("inv_") ? token.slice(4).split(".") : [];
  return parts.length === 3 && parts.every((part) => /^[\w-]{1,128}$/.test(part)) ? parts[1] : null;
};

/**
 * Issue 887: when a person declines a workroom's invitation for their organization, that organization's own audit log
 * records it, naming the admin who declined by ID and the invitation by ID, nothing else. The room's audit still names
 * no one (ruling 64). The API decides the decline from the room's and the agent's current state; this writes only after
 * its 200, and only while the person still administers the organization by the directory's own current rows, so nothing
 * the client sent decides it. A retry the API answers 200 again records nothing new, and an entry not written answers
 * 503 so that retry records it.
 */
export async function recordInvitationDecline(env: Pick<Env, "DB">, method: string, path: string, body: string | undefined, person: string, response: Response): Promise<Response | null> {
  if (method !== "POST" || path !== "/v1/invitations/decline" || response.status !== 200) return null;
  const answer = await response.json<Record<string, unknown>>().catch(() => null);
  if (!answer) return json({ error: { code: "internal_error", message: "internal_error" } }, 502);
  let sent: { token?: unknown; org_id?: unknown } | null = null;
  try {
    sent = JSON.parse(body ?? "");
  } catch {}
  const invitation = workroomInvitationId(sent?.token);
  const org = typeof sent?.org_id === "string" ? sent.org_id : null;
  if (invitation && org) {
    try {
      await env.DB.prepare(
        `INSERT INTO org_audit (id, org_id, actor_id, action, target_id, role, created_at) SELECT ?, ?, ?, 'workroom_invitation.declined', ?, NULL, ? WHERE EXISTS (SELECT 1 FROM org_member WHERE org_id = ? AND person_id = ? AND role = 'admin') AND NOT EXISTS (SELECT 1 FROM org_audit WHERE org_id = ? AND action = 'workroom_invitation.declined' AND target_id = ?)`,
      ).bind(newId("oau"), org, person, invitation, Date.now(), org, person, org, invitation).run();
    } catch {
      console.error("decline not audited", org, invitation);
      return denied("temporarily_unavailable", 503);
    }
  }
  return json(answer, 200);
}
