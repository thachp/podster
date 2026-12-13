// The fake GitHub's gate (fake-github.ts), as the specs drive it: a mint, a read or a held call waits at the gate of a
// repository's ID until a test lets it go. A test waits for a call to reach the gate on the fake's own long-poll, which
// answers as soon as one is held there, never on a timer or a wall-clock bound.

/** Resolves once a call (a gated mint, a gated read or a `/hold`) is waiting at gate `repo`: at once if one already is. */
export const reachedGate = async (repo: number) => {
  const res = await fetch(`https://github-fake.example.com/gate-reached?repo=${repo}`);
  if (!res.ok) throw new Error(`gate-reached: ${res.status}`);
  await res.body?.cancel();
};

/** Lets every call waiting at gate `repo` answer. */
export const releaseGate = async (repo: number) => {
  const res = await fetch("https://github-fake.example.com/agent-release", { method: "POST", body: JSON.stringify({ id: repo }) });
  if (!res.ok) throw new Error(`agent-release: ${res.status}`);
  await res.body?.cancel();
};
