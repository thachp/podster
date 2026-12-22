// Offline checks of the bodies the spike sends and its guards. Run: node --test spike.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { orgAllowed, podsterBranches, podsterTags, podsterTasks, readsBackAsSent, repoBase, scrub } from "./spike.mjs";

test("the organization must be repeated exactly", () => {
  assert.equal(orgAllowed("podsterdev", "podsterdev"), true);
  assert.equal(orgAllowed("podsterdev", undefined), false);
  assert.equal(orgAllowed("podsterdev", "podsterdev2"), false);
  assert.equal(orgAllowed("a/b", "a/b"), false);
});

test("repository names follow spike-f6-<date>-<rand>", () => {
  assert.equal(repoBase(new Date("2026-12-21T05:00:00Z"), "ab12"), "spike-f6-20261221-ab12");
});

test("podster-tags targets tags with no bypass", () => {
  const b = podsterTags();
  assert.equal(b.target, "tag");
  assert.deepEqual(b.conditions.ref_name.include, ["~ALL"]);
  assert.deepEqual(b.bypass_actors, []);
  assert.deepEqual(b.rules.map((r) => r.type), ["creation", "update", "deletion"]);
});

test("podster-branches and podster-tasks bypass the merge App alone", () => {
  const br = podsterBranches("7");
  assert.deepEqual(br.conditions.ref_name, { include: ["~ALL"], exclude: ["refs/heads/podster/*"] });
  assert.deepEqual(br.bypass_actors, [{ actor_id: 7, actor_type: "Integration", bypass_mode: "always" }]);
  assert.deepEqual(br.rules.map((r) => r.type), ["creation", "update", "deletion", "non_fast_forward"]);
  const ta = podsterTasks(7);
  assert.deepEqual(ta.conditions.ref_name.include, ["refs/heads/podster/*"]);
  assert.deepEqual(ta.rules.map((r) => r.type), ["non_fast_forward", "deletion"]);
});

test("a read-back counts only when it matches what was sent", () => {
  const sent = podsterTasks(7);
  const got = { ...sent, id: 1, rules: [{ type: "deletion" }, { type: "non_fast_forward" }] };
  assert.equal(readsBackAsSent(sent, got), true);
  assert.equal(readsBackAsSent(sent, { ...got, bypass_actors: [] }), false);
  assert.equal(readsBackAsSent(sent, { ...got, enforcement: "evaluate" }), false);
  assert.equal(readsBackAsSent(sent, null), false);
});

test("token-shaped text is cut", () => {
  assert.equal(scrub("x ghs_abcDEF123 y"), "x [token] y");
  assert.equal(scrub("github_pat_11AA_bb"), "[token]");
});
