/**
 * People's display names on a room's members read (issue 784). The API decides which member rows a person may see, and
 * it holds no names. On a successful `GET /v1/workspaces/{ws}` the gateway adds `name`, the person's own account name
 * from Better Auth's rows, to each person row the API already returned, `owner_name` for the `owner` ID the read
 * already holds, and `ship_off_by_name` for the `ship_off_by` ID it holds (issue 891: who turned the room's Ship off, which
 * the API names only to people who aren't guests). It adds no row and no other field: never an email or an image, and nothing on an agent's row. A person
 * with no name, or no account row, gets no `name` (or `owner_name`).
 *
 * It's display data. It's what that person calls themselves, so screens show it as untrusted text, and nothing decides
 * anything from it. Only a person's session read gets it; agents' reads are unchanged.
 */

const ROOM_READ = /^\/v1\/workspaces\/[^/]+$/;
const PERSON_ID = /^per_[\w-]+$/;
/** A room holds at most 50 members; this keeps each query well under D1's bound-parameter limit anyway. */
const CHUNK = 50;

/**
 * A person's room read with names added, or null for any other answer, which passes through untouched. A body that isn't
 * JSON is the API failing, so it's a 502 as elsewhere. If the names can't be read, the rows go out without them.
 */
export async function roomReadWithNames(db: D1Database, method: string, path: string, response: Response): Promise<Response | null> {
  if (method !== "GET" || !ROOM_READ.test(path) || response.status !== 200) return null;
  const body = await response.json<unknown>().catch(() => undefined);
  const headers = { "content-type": "application/json" };
  if (body === undefined) return new Response(JSON.stringify({ error: { code: "internal_error", message: "internal_error" } }), { status: 502, headers });
  return new Response(JSON.stringify(await withMemberNames(db, body)), { status: 200, headers });
}

/** The names of these people, by person ID. Only people with a non-empty account name are in it. */
export async function personNames(db: D1Database, people: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const ids = [...new Set(people.filter((id) => PERSON_ID.test(id)))].map((id) => id.slice("per_".length));
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const { results } = await db.prepare(`SELECT id, name FROM "user" WHERE id IN (${chunk.map(() => "?").join(", ")})`).bind(...chunk).all<{ id: string; name: string | null }>();
    for (const row of results) if (typeof row.name === "string" && row.name.trim()) names.set(`per_${row.id}`, row.name);
  }
  return names;
}

/**
 * The room read's body with names on its person rows, and `owner_name` beside an `owner` ID it already holds. Nothing
 * else changes. A body that isn't an object is left as it was.
 */
export async function withMemberNames(db: D1Database, body: unknown): Promise<unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const read = body as { members?: unknown; owner?: unknown; owner_name?: unknown; ship_off_by?: unknown; ship_off_by_name?: unknown };
  // Never a value the API sent under these keys: only the gateway's own rows name anyone.
  delete read.owner_name;
  delete read.ship_off_by_name;
  const isPerson = (row: unknown): row is { principal_id: string; kind: "person"; name?: string } =>
    !!row && typeof row === "object" && (row as { kind?: unknown }).kind === "person" && typeof (row as { principal_id?: unknown }).principal_id === "string";
  const people = Array.isArray(read.members) ? read.members.filter(isPerson) : [];
  for (const row of people) delete row.name;
  const owner = typeof read.owner === "string" && PERSON_ID.test(read.owner) ? read.owner : null;
  const shipOffBy = typeof read.ship_off_by === "string" && PERSON_ID.test(read.ship_off_by) ? read.ship_off_by : null;
  if (!people.length && !owner && !shipOffBy) return body;
  const ids = [...people.map((row) => row.principal_id), ...(owner ? [owner] : []), ...(shipOffBy ? [shipOffBy] : [])];
  const names = await personNames(db, ids).catch(() => new Map<string, string>());
  for (const row of people) {
    const name = names.get(row.principal_id);
    if (name) row.name = name;
  }
  const ownerName = owner ? names.get(owner) : undefined;
  if (ownerName) read.owner_name = ownerName;
  const shipOffByName = shipOffBy ? names.get(shipOffBy) : undefined;
  if (shipOffByName) read.ship_off_by_name = shipOffByName;
  return body;
}
