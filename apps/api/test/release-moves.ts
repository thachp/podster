import { env, runInDurableObject } from "cloudflare:test";

// The room's record of its Release branch's moves (issue 835, room step 84), for a test that writes a merge's row by hand
// instead of running the merge job, which records the moves itself. Records every succeeded merge not yet recorded, in
// the order step 84's backfill uses, so the newest merge written is the release candidate.
export function recordMerges(sql: { exec: (query: string, ...bindings: unknown[]) => unknown }): void {
  sql.exec(`INSERT INTO release_branch_move (branch_role, sha, kind, task_id, recorded_at)
    SELECT r.role, c.merge_sha, 'merge', c.task_id, c.merge_finished_at
      FROM task_change c JOIN (SELECT 'preview' AS role UNION ALL SELECT 'release') r
     WHERE c.merge_state = 'succeeded' AND c.merge_sha IS NOT NULL AND c.merge_finished_at IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM release_branch_move m WHERE m.kind = 'merge' AND m.task_id = c.task_id AND m.sha = c.merge_sha)
     ORDER BY c.merge_finished_at, c.task_id, r.role`);
}

/**
 * Makes GitHub's stand-in agree with the room's record of its Release branch (issue 835, slice R3), as it would after
 * the merges a test wrote by hand, which GitHub never saw: the branch releases come from (the ready separate one, else
 * the default branch) is at the room's newest recorded `release` move, and each recorded commit's history holds every
 * commit recorded before it, and every commit a release of the room's names, as a line of merges would.
 */
export async function syncBranch(room: string): Promise<void> {
  const bindings = env as any;
  const stub = bindings.WORKSPACE.get(bindings.WORKSPACE.idFromName(room));
  const facts = await runInDurableObject(stub, (_: unknown, state: any) => {
    const sql = state.storage.sql;
    const link = sql.exec("SELECT provider_repo_id, default_branch FROM repo_link WHERE provider = 'github'").toArray()[0];
    let releasing: string | null = null;
    try { releasing = sql.exec("SELECT releasing FROM release_branch_setup").toArray()[0]?.releasing ?? null; } catch { releasing = null; }
    const moves = sql.exec("SELECT kind, sha FROM release_branch_move WHERE branch_role = 'release' ORDER BY seq").toArray() as { kind: string; sha: string | null }[];
    const released = sql.exec("SELECT DISTINCT commit_sha FROM release").toArray().map((row: any) => row.commit_sha as string);
    return { repo: link?.provider_repo_id as number | undefined, branch: (releasing ?? link?.default_branch) as string | undefined, moves, released };
  }) as { repo?: number; branch?: string; moves: { kind: string; sha: string | null }[]; released: string[] };
  if (!facts.repo || !facts.branch) return;
  const line = facts.moves.map((move) => move.sha).filter((sha): sha is string => !!sha);
  const newest = facts.moves.at(-1);
  const history: Record<string, string[]> = {};
  line.forEach((sha, at) => {
    history[sha] = [...new Set([...line.slice(0, at), ...facts.released.filter((other) => !line.includes(other))])].filter((other) => other !== sha);
  });
  const heads = { [facts.branch]: newest?.sha ?? null };
  const res = await fetch(`https://github-release-fake.example.com/branch?repo=${facts.repo}`, { method: "POST", body: JSON.stringify({ heads, history }) });
  if (res.status !== 200) throw new Error(`syncBranch: ${res.status}`);
}
