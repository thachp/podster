import { createHash, createVerify, generateKeyPairSync } from "node:crypto";

// A stand-in for the part of GitHub the release job's read uses (M6 step 5): the read-only App's installation token,
// two tree reads and raw blobs, a preview's merge checks' compares (2026-11-29), and nothing else. It is apart from
// `fake-github.ts`, which stands in for the other three Apps: this App has its own ID, installation and key, and a call that isn't this App's is left to that file.
// Everything it holds is in memory, in the test run's own process.

export const FAKE_RELEASE = { appId: 777004, installationId: 888004 };
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
/** As GitHub hands an App's key out: PKCS#1 PEM. */
export const FAKE_RELEASE_KEY_PEM = pair.privateKey.export({ type: "pkcs1", format: "pem" }) as string;

type Tree = { tree: unknown[]; truncated?: boolean };
/**
 * `ancestry[commit]` lists the commits that commit holds, and `apart[commit]` those it doesn't, for the compare a preview's
 * merge check makes. A pair in neither is a commit this stand-in doesn't know: `404`.
 */
/**
 * `compares["<base>...<head>"]` is a Demo revision's compare (issue 979): its status, `ahead_by` and changed files, as
 * GitHub lists them, each `{ filename, previous_filename? }`. A pair there is answered from it, before anything else.
 */
type Compared = { status: string; ahead_by: number; files: { filename: string; previous_filename?: string }[] };
type Repo = { trees: Record<string, Tree>; blobs: Record<string, string>; ancestry?: Record<string, string[]>; apart?: Record<string, string[]>; compares?: Record<string, Compared> };
/** What a test makes go wrong. Each is one thing GitHub, or something in its place, could answer. */
type Faults = {
  /**
   * The token call: a status, or a token that isn't exactly what was asked for. `long_token` is a good one in GitHub's
   * current shape, `ghs_APPID_JWT` and 600 characters; the `token_*` ones are tokens no header or credential line may carry.
   */
  token?: number | "another_repo" | "more_permissions" | "no_token" | "long_token" | "token_crlf" | "token_space" | "token_colon" | "token_too_long";
  /** A tree read, by the sha asked for: a status, an answer too long to parse, one that isn't a tree, or a `200` that isn't JSON at all. */
  tree?: Record<string, number | "too_long" | "not_a_tree" | "html">;
  /** A blob read, by its sha: a status, bytes that aren't the file's, or more bytes than a file may have. A list is taken one read at a time, so a file can be right the first time it is read and wrong the second. */
  blob?: Record<string, number | "other_bytes" | "too_long" | "html" | (number | "other_bytes" | "too_long" | "html" | "ok")[]>;
  /** A compare's answer: a status, an answer too long to read, or a status word GitHub doesn't give. */
  compare?: number | "too_long" | "odd_status";
  /** What revoking the token answers. 204 unless set. */
  revoke?: number;
  /** A branch head's read (issue 835): a status, or a `200` naming a tag rather than a commit. */
  ref?: number | "not_a_commit";
};
/**
 * The Release branch as GitHub has it (issue 835, slice R3): each branch's head, and each commit's history, the commits
 * it holds besides itself, for the compare of the live release's commit with the candidate. Apart from `Repo`, so a test
 * that seeds trees for an upload keeps its branch.
 */
type Branches = { heads: Record<string, string>; history: Record<string, string[]> };
type Call = { method: string; path: string; accept: string | null; auth: "app" | "token" | "bad" };
/**
 * Everything about one repository: what it holds, what a test made go wrong for it, and what was asked about it.
 * **Each spec file uses a repository of its own,** and resets and reads only that one: spec files run at the same time
 * against this one stand-in, and one must never clear what another is in the middle of.
 */
type World = { repo?: Repo; branches: Branches; faults: Faults; calls: Call[]; minted: unknown[]; mostBlobsAtOnce: number; blobsUnderWay: number };
let worlds = new Map<number, World>();
const world = (repo: number) => {
  let found = worlds.get(repo);
  if (!found) { found = { branches: { heads: {}, history: {} }, faults: {}, calls: [], minted: [], mostBlobsAtOnce: 0, blobsUnderWay: 0 }; worlds.set(repo, found); }
  return found;
};
/** A token, the repository it names, and the repository it was asked for, whose world its calls are logged in. */
let tokens = new Map<string, { repo: number; asked: number; permissions: Record<string, string>; revoked: boolean }>();

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const decode = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
/** Whether a bearer is this App's own JWT: its ID, RS256, ten minutes at most, signed with its key. */
function ownJwt(bearer: string): boolean {
  const [header, claims, signature] = bearer.split(".");
  if (!header || !claims || !signature) return false;
  try {
    const { alg, typ } = decode(header);
    const { iss, iat, exp } = decode(claims);
    const now = Math.floor(Date.now() / 1000);
    if (alg !== "RS256" || typ !== "JWT" || iss !== String(FAKE_RELEASE.appId)) return false;
    if (typeof iat !== "number" || typeof exp !== "number" || exp - iat > 600 || iat > now || exp < now) return false;
    return createVerify("RSA-SHA256").update(`${header}.${claims}`).verify(pair.publicKey, Buffer.from(signature, "base64url"));
  } catch {
    return false;
  }
}
/** Git's name for a file's bytes: the SHA-1 of `blob <length>\0` and then the bytes. */
export const blobSha = (bytes: Uint8Array) => createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

export async function fakeGithubRelease(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.hostname === "github-release-fake.example.com") {
    const asked = Number(url.searchParams.get("repo"));
    if (url.pathname === "/reset") {
      // One repository's world only. Its tokens go with it.
      worlds.delete(asked);
      for (const [token, held] of tokens) if (held.asked === asked) tokens.delete(token);
      return json({ ok: true });
    }
    if (url.pathname === "/seed") {
      const { repo, trees, blobs, ancestry, apart, compares } = (await request.json()) as { repo: number } & Repo;
      world(repo).repo = { trees, blobs, ancestry, apart, compares };
      return json({ ok: true });
    }
    if (url.pathname === "/branch") {
      // Merged into what the repository's branches already hold: a head named `null` is a branch that isn't there.
      const { heads, history } = (await request.json()) as Partial<{ heads: Record<string, string | null>; history: Record<string, string[]> }>;
      const here = world(asked).branches;
      for (const [name, sha] of Object.entries(heads ?? {})) { if (sha === null) delete here.heads[name]; else here.heads[name] = sha; }
      Object.assign(here.history, history ?? {});
      return json({ ok: true });
    }
    if (url.pathname === "/fault") { world(asked).faults = (await request.json()) as Faults; return json({ ok: true }); }
    if (url.pathname === "/state") {
      const seen = world(asked);
      return json({ calls: seen.calls, minted: seen.minted, mostBlobsAtOnce: seen.mostBlobsAtOnce, tokens: [...tokens.values()].filter((held) => held.asked === asked).map(({ repo, permissions, revoked }) => ({ repo, permissions, revoked })) });
    }
    return json({ message: "no such control" }, 404);
  }
  if (url.hostname !== "api.github.com") return null;
  const bearer = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  const path = url.pathname + url.search;
  const held = tokens.get(bearer);

  // The token call, for this App's installation only.
  if (url.pathname === `/app/installations/${FAKE_RELEASE.installationId}/access_tokens`) {
    const own = request.method === "POST" && ownJwt(bearer);
    if (!own) return json({ message: "Bad credentials" }, 401);
    const body = (await request.json()) as { repository_ids?: number[]; permissions?: Record<string, string> };
    const repo = body.repository_ids?.[0] ?? 0;
    const here = world(repo);
    here.calls.push({ method: request.method, path, accept: request.headers.get("accept"), auth: "app" });
    here.minted.push(body);
    const faults = here.faults;
    if (typeof faults.token === "number") return json({ message: "SECRET-PROVIDER-TEXT" }, faults.token);
    const id = crypto.randomUUID().replaceAll("-", "");
    const long = (length: number) => {
      const head = `ghs_888004_eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.${id}`;
      const tail = ".Zq9-Xk3_Lm7Vb2Nc8Wd4Ts6Yh-0_aB";
      return head + "eyJpc3MiOiJnaXRodWIifQ-_x9".repeat(Math.ceil(length / 26)).slice(0, length - head.length - tail.length) + tail;
    };
    const shaped: Partial<Record<NonNullable<Faults["token"]>, string>> = {
      long_token: long(600),
      // Under 512 bytes, which the room's old check took as long as they were ASCII.
      token_crlf: `${long(200)}\r\nx-evil: 1`,
      token_space: `${long(150)} ${long(150)}`,
      token_colon: `${long(150)}:${long(150)}`,
      token_too_long: long(4097),
    };
    const token = (typeof faults.token === "string" ? shaped[faults.token] : undefined) ?? `ghs_release_${id}`;
    const granted = faults.token === "more_permissions" ? { ...body.permissions, pull_requests: "write" } : { ...body.permissions };
    const named = faults.token === "another_repo" ? repo + 1 : repo;
    tokens.set(token, { repo: named, asked: repo, permissions: granted, revoked: false });
    return json({ ...(faults.token === "no_token" ? {} : { token }), expires_at: new Date(Date.now() + 3_600_000).toISOString(), permissions: granted, repository_selection: "selected", repositories: [{ id: named }] }, 201);
  }
  // Everything else here is asked with one of this App's tokens. Anything not asked with one is not this file's.
  if (!held) return null;
  const here = world(held.asked);
  const faults = here.faults;
  here.calls.push({ method: request.method, path, accept: request.headers.get("accept"), auth: held.revoked ? "bad" : "token" });
  if (held.revoked) return json({ message: "Bad credentials" }, 401);
  if (url.pathname === "/installation/token" && request.method === "DELETE") {
    if (faults.revoke && faults.revoke !== 204) return json({ message: "SECRET-PROVIDER-TEXT" }, faults.revoke);
    held.revoked = true;
    return new Response(null, { status: 204 });
  }
  if (request.method !== "GET") return json({ message: "Resource not accessible by integration" }, 403);
  // A branch's head (issue 835): the ref's object, with what GitHub's answer carries beside it, which the room never reads.
  const ref = url.pathname.match(/^\/repositories\/(\d+)\/git\/ref\/heads\/([A-Za-z0-9._\/-]+)$/);
  if (ref) {
    if (Number(ref[1]) !== held.repo) return json({ message: "Not Found" }, 404);
    if (typeof faults.ref === "number") return json({ message: "SECRET-PROVIDER-TEXT" }, faults.ref);
    const head = worlds.get(Number(ref[1]))?.branches.heads[ref[2]];
    if (!head) return json({ message: "Not Found" }, 404);
    return json({ ref: `refs/heads/${ref[2]}`, node_id: "SECRET-NODE", object: { sha: head, type: faults.ref === "not_a_commit" ? "tag" : "commit", url: "x" } });
  }
  const compare = url.pathname.match(/^\/repositories\/(\d+)\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/);
  if (compare) {
    const stored = worlds.get(Number(compare[1]))?.repo;
    const branches = worlds.get(Number(compare[1]))?.branches;
    const history = branches?.history ?? {};
    const known = (sha: string) => sha in history;
    if (Number(compare[1]) !== held.repo || (!stored && !(branches && Object.keys(history).length))) return json({ message: "Not Found" }, 404);
    if (typeof faults.compare === "number") return json({ message: "SECRET-PROVIDER-TEXT" }, faults.compare);
    const [base, head] = [compare[2], compare[3]];
    // A Demo revision's compare (issue 979), with its files, as a test seeded it. Patches and commit text are padding the
    // room never reads.
    const seeded = stored?.compares?.[`${base}...${head}`];
    if (seeded) {
      const answer = { ...seeded, commits: [{ commit: { message: "SECRET-COMMIT-TEXT" } }], files: seeded.files.map((file) => ({ ...file, patch: "SECRET-PATCH" })) };
      return json(faults.compare === "too_long" ? { ...answer, padding: "x".repeat(5_000_000) } : answer);
    }
    // A preview check's seeded sets first, then the branches' history (issue 835: base the live commit, head the candidate).
    // **The history answers any pair it knows**, so a preview merge check whose test wants a pair "not known" (a 404) must
    // keep that pair out of `history`: `syncBranch` records only the merges the room had when it was called, and
    // preview.spec.ts's `merged` helper doesn't call it for that reason. A pair in neither is still a 404.
    const bySets = base === head ? "identical" : stored?.ancestry?.[base]?.includes(head) ? "behind" : stored?.apart?.[base]?.includes(head) ? "ahead" : null;
    const status = bySets ?? (history[head]?.includes(base) ? "ahead" : history[base]?.includes(head) ? "behind" : known(base) && known(head) ? "diverged" : null);
    if (status === null) return json({ message: "Not Found" }, 404);
    // What GitHub's answer carries beside its status, which the room never reads: commit text and files.
    const answer = { status: faults.compare === "odd_status" ? "sideways" : status, commits: [{ commit: { message: "SECRET-COMMIT-TEXT" } }], files: [] };
    return json(faults.compare === "too_long" ? { ...answer, padding: "x".repeat(300_000) } : answer);
  }
  const tree = url.pathname.match(/^\/repositories\/(\d+)\/git\/trees\/([0-9a-f]{40})$/);
  const blob = url.pathname.match(/^\/repositories\/(\d+)\/git\/blobs\/([0-9a-f]{40})$/);
  const repo = Number((tree ?? blob)?.[1]);
  const stored = worlds.get(repo)?.repo;
  // A token reaches the one repository it was minted for, and reads only.
  if (!(tree || blob) || repo !== held.repo || !stored) return json({ message: "Not Found" }, 404);
  if (tree) {
    const fault = faults.tree?.[tree[2]];
    if (typeof fault === "number") return json({ message: "SECRET-PROVIDER-TEXT" }, fault);
    if (fault === "not_a_tree") return json({ sha: tree[2], url: "x" });
    // Something between GitHub and here answering in its place: a `200` that is a page and no tree.
    if (fault === "html") return new Response("<!doctype html><title>Sign in</title><p>SECRET-PROVIDER-TEXT</p>", { status: 200, headers: { "content-type": "text/html" } });
    const found = stored.trees[tree[2]];
    if (!found) return json({ message: "Not Found" }, 404);
    // Asked for recursively or not, this stand-in answers what the test seeded under that sha.
    const answer = { sha: tree[2], tree: found.tree, truncated: found.truncated ?? false };
    return json(fault === "too_long" ? { ...answer, padding: "x".repeat(1_000_001) } : answer);
  }
  // Counted while the answer is held for one turn of the event loop, so reads sent together are seen together.
  here.blobsUnderWay += 1;
  here.mostBlobsAtOnce = Math.max(here.mostBlobsAtOnce, here.blobsUnderWay);
  await new Promise((turn) => setImmediate(turn));
  here.blobsUnderWay -= 1;
  const set = faults.blob?.[blob![2]];
  const taken = Array.isArray(set) ? set.shift() : set;
  const fault = taken === "ok" ? undefined : taken;
  if (typeof fault === "number") return json({ message: "SECRET-PROVIDER-TEXT" }, fault);
  const file = stored.blobs[blob![2]];
  if (file === undefined) return json({ message: "Not Found" }, 404);
  // The file's own bytes only for the raw type, as the job asks. A type no file should be given, to show it is never read.
  if (request.headers.get("accept") !== "application/vnd.github.raw+json") return json({ message: "this stand-in answers raw reads only" }, 415);
  // A page in the file's place: something between GitHub and here answering `200` for it.
  const page = "\n<!DOCTYPE html><title>Sign in</title><p>SECRET-PROVIDER-TEXT</p>";
  const bytes = fault === "too_long" ? new Uint8Array(5_000_001) : fault === "other_bytes" ? new TextEncoder().encode("not the file") : fault === "html" ? new TextEncoder().encode(page) : Buffer.from(file, "base64");
  return new Response(bytes, { headers: { "content-type": "text/html; charset=utf-16be" } });
}
