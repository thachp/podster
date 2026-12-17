// The IDs a spec file gives the shared stand-ins, `fake-github.ts` and `fake-github-release.ts`, and the label prefix it
// gives `fake-content.ts`'s upload part. Those stand-ins run once, in the test run's own process, for every spec file at
// the same time, and keep what they hold by repository ID or by script name. Two files that use the same ID reset, seed
// and fault each other's world mid-test, and pass or fail by timing: `release-read` and `release-driver` once both used
// 987650777.
//
// So each spec file that keys a stand-in gets a block of its own here, by its file name, and takes every such ID from
// `fakeIds("<its name>")`. Blocks don't overlap, and `e2e/fake-ids-check.mjs` (CI's `selftests` job) fails when a block or a
// tag is used twice, when a file that keys a stand-in doesn't take its IDs here under its own name, or when it writes
// such an ID as a number of its own or computes one from another (`REPO + 1`): it takes another from its block instead.

const FIRST = 600_000_000;
/** How many IDs a block holds. The last is below 2^31, as GitHub's repository IDs have been. */
const BLOCK = 10_000_000;
/** The first IDs of a block are fixed, by number; the rest are handed out by `next()`. */
const FIXED = 1_000;

/** Each spec file's block, and its label tag: two lowercase letters, so one label prefix is never the start of another. */
export const FAKE_ID_BLOCKS = {
  "app-store": { block: 13, tag: "as" },
  "demo-hostname": { block: 27, tag: "dh" },
  "design-demo-gaps": { block: 29, tag: "dg" },
  "design-demo-job": { block: 26, tag: "dj" },
  "design-demo-reads": { block: 28, tag: "dr" },
  "existing-repo-link": { block: 16, tag: "el" },
  "existing-repo-sync": { block: 17, tag: "es" },
  "existing-repo-send": { block: 18, tag: "en" },
  "existing-repo-lifecycle": { block: 19, tag: "ec" },
  "merge-task": { block: 1, tag: "mt" },
  "no-code-switch": { block: 25, tag: "nc" },
  "preview": { block: 14, tag: "pw" },
  "preview-hostname": { block: 15, tag: "ph" },
  "provisioning": { block: 2, tag: "pv" },
  "release-driver": { block: 3, tag: "rd" },
  "release-approval": { block: 21, tag: "ap" },
  "release-branch-check": { block: 22, tag: "bk" },
  "release-branches": { block: 20, tag: "bx" },
  "release-commit": { block: 23, tag: "rc" },
  "release-marker": { block: 9, tag: "rm" },
  "release-promotion": { block: 24, tag: "pm" },
  "release-read": { block: 4, tag: "rr" },
  "release-rollback": { block: 12, tag: "rb" },
  "release-status": { block: 11, tag: "rs" },
  "release-uncertain": { block: 10, tag: "un" },
  "release-upload": { block: 5, tag: "ru" },
  "repo-access": { block: 6, tag: "ra" },
  "repo-readiness": { block: 7, tag: "ry" },
  "task-change": { block: 8, tag: "tc" },
  "worker-versions": { block: 30, tag: "wv" },
} as const;

export function fakeIds(spec: keyof typeof FAKE_ID_BLOCKS) {
  const { block, tag } = FAKE_ID_BLOCKS[spec];
  const first = FIRST + block * BLOCK;
  // A different start on every run, so a rerun in the same process (watch mode) never meets the last run's state.
  let last = first + FIXED + Math.floor(Math.random() * (BLOCK / 2 / 10)) * 10;
  return {
    /** This file's fixed ID number `n`. */
    id(n: number): number {
      if (!Number.isInteger(n) || n < 0 || n >= FIXED) throw new Error(`fake ID ${n} is outside ${spec}'s fixed IDs`);
      return first + n;
    },
    /** An ID nothing else in this run has had: one more than the last. */
    next(): number {
      if (++last >= first + BLOCK) throw new Error(`${spec} ran out of fake IDs`);
      return last;
    },
    /** The start of every app label this file makes, for the stand-in's scripts, which are named by label. */
    tag,
  };
}
