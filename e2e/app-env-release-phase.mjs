// The app env release phase of m6-code-app-staging.mjs: APP-ENV.md section 12's cases that need a release (ENV-01,
// ENV-05, ENV-06, ENV-08's plain case, ENV-09, and ENV-11 where it can be read from outside). The run starts it during
// M6-CX1's wait for the store's deletion, which is otherwise idle, so the job stays inside the workflow's 60 minutes.
//
// Two rooms of its own, in the run's organization, with the run's owner, admin and coding agent, so it takes no sign-up:
//
// - Room E1, public, an app with code and no store (app-env-release-phase-lib.mjs's module answers its variable on
//   /api/env). Its uploads: release 1 (ENV-01) and release 3 (ENV-08), its 2 an hour. Release 2 ends at its approval
//   (ENV-05) and uploads nothing; the rollback switches back to release 1's kept script with no upload (ENV-08).
// - Room E2, public, a static site: one upload (ENV-09). Then the owner deletes it (ENV-11).
//
// The admin, with a deploy grant in each room, asks for every release and the rollback; the owner approves each, with
// the `env_version` the approval read showed. Variable values are random test strings: each is given to the run's scrub
// before it is used, and only whether an answer matched is printed. Two more public repositories in podsterdev are left
// for the owner, as the run's own is.
//
// Before a room's setup or a case starts, at least 17 minutes of the run's 52-minute budget must be left, or it is NOT
// RUN, out of time. The run also stops itself at 54 minutes (m6-code-app-staging.mjs, HARD_STOP_MS), which ends the phase
// with Halt, and its clean-up runs. It imports lib.mjs's packages, so the run imports it only once it is past its dry run.
import { randomBytes } from "node:crypto";
import { eq, key, ok } from "./lib.mjs";
import { cause, Halt, refusedAs } from "./m6-release-run.mjs";
import { defaultHostProblem, DEPLOY_GRANT, SETTLED, SITE } from "./m6-release-staging-lib.mjs";
import { ENV_NAME, ENV_PLAN, envAnswer, envAnswerState, envAppFiles, noChanges, outOfTime, sameNames, testValue } from "./app-env-release-phase-lib.mjs";

/**
 * The phase, for one run. `run` is the run's releaseRun; `results` an EnvResults; `startedMs` when the run started, for
 * the time guard. Answers `{ run, cleanUp }`: `run()` throws only Halt, and `cleanUp()` answers lines to print.
 */
export function envPhase({ run, owner, admin, coder, team, publisher, options, runName, tag, results, startedMs }) {
  const { say, hostAsk, within } = run;
  /** The phase's rooms, for clean-up: `{ id, label, name, releaseOn, deleted }`. */
  const rooms = [];
  const W = (room) => `/v1/workspaces/${room}`;

  // ---- reads and writes in a room ----

  const envRead = (room) => owner.must("GET", `${W(room)}/app-env`);
  /** The value each room's variable holds now, as the phase last set it. */
  const current = new Map();
  /** Sets the variable to `value` at the set's version now; answers the new version. The value is scrubbed first. */
  async function setValue(room, value) {
    run.secret(value);
    const { version } = await envRead(room);
    const changed = await owner.must("PUT", `${W(room)}/app-env/${ENV_NAME}`, { kind: "plain", value, expected_version: version });
    current.set(room, value);
    ok(typeof changed?.version === "number" && changed.version > version, `the variable's set didn't move past version ${version}`);
    return changed.version;
  }
  const releaseOf = async (room, id) => ((await owner.must("GET", `${W(room)}/releases`)).releases ?? []).find((r) => r.id === id) ?? null;
  const approvalOf = async (room, id) => ((await owner.must("GET", `${W(room)}/release-approvals`)).releases ?? []).find((r) => r.id === id) ?? null;
  const ask = async (room, task) => (await admin.must("POST", `${W(room)}/releases`, { task_id: task.id, commit_sha: task.mergeSha }, { idempotencyKey: key() })).id;
  /** Approves as the owner with the approval read's `env_version`. Answers the approval read and the answer. */
  async function approve(room, id) {
    const view = await approvalOf(room, id);
    ok(typeof view?.env_version === "number", `release ${id}'s approval read has no env_version`);
    const answer = await owner.dash("POST", `${W(room)}/releases/${id}/approve`, { env_version: view.env_version });
    ok(answer.ok && answer.body?.state !== "failed", `approving release ${id}: HTTP ${answer.status} ${answer.code ?? answer.body?.failure_code ?? ""}`);
    return { view, answer };
  }
  /** Waits for release `id` to settle, by the room's list, and requires it served. Answers how long it took. */
  async function served(room, id) {
    let value;
    try {
      ({ value } = await within(options.releaseWait, `release ${id} settling`, () => releaseOf(room, id), (r) => SETTLED.includes(r?.state), 5000));
    } catch (error) {
      if (error instanceof Halt) throw error;
      const last = await releaseOf(room, id).catch(() => null);
      throw new Error(`${cause(error)}; it was last ${last?.state ?? "unread"}${["queued", "uploading", "uncertain"].includes(last?.state) ? ". A release stays queued when its room has spent its 2 uploads in the hour" : ""}`);
    }
    eq([value.state, value.failure_code ?? null], ["served", null], `release ${id}`);
  }
  /** The room's default host, its label scrubbed. */
  async function hostOf(room) {
    const config = await owner.must("GET", `${W(room)}/release-config`);
    const at = defaultHostProblem(config.default_host);
    ok(!at.problem, at.problem);
    run.secret(at.label);
    return config.default_host;
  }
  /** One read of E1's /api/env: the module's answer, or null. */
  const envOn = async (host) => envAnswer((await hostAsk(`https://${host}/api/env`)).body, tag);
  /** Polls E1's /api/env until it answers `expected`, within the takedown wait. Answers the answer and the seconds. */
  async function answering(host, expected, what) {
    let last = "unread";
    try {
      const { value, seconds } = await within(options.takedownWait, what, () => envOn(host), (answer) => (last = envAnswerState(answer, expected)) === "expected");
      return { answer: value, seconds };
    } catch (error) {
      if (error instanceof Halt) throw error;
      throw new Error(`${cause(error)}; the app last answered ${last}`);
    }
  }

  // ---- cases ----

  /** Runs one case, unless the run's time is short or a case it needs didn't pass. Throws only Halt. */
  async function envCase(id, needs, body) {
    if (run.stopping) throw new Halt(run.why);
    const late = outOfTime(startedMs, Date.now());
    if (late) return results.add(id, "notRun", late);
    const missing = needs.filter((need) => !results.passed(need));
    if (missing.length) return results.add(id, "fail", `not shown: it needs ${missing.join(" and ")} to have passed`);
    try {
      results.add(id, "pass", (await body()) ?? "");
    } catch (error) {
      if (error instanceof Halt) throw error;
      results.add(id, "fail", cause(error));
    }
  }
  const fixedNotRun = (id) => {
    const entry = ENV_PLAN.find((e) => e.id === id);
    results.add(id, "notRun", entry.notRunHere);
  };
  /** Sets up a room for `ids`, or gives each its result if it can't be: out of time (NOT RUN) or a failed setup (FAIL). */
  async function setUp(label, ids, body) {
    if (run.stopping) throw new Halt(run.why);
    const late = outOfTime(startedMs, Date.now());
    if (late) {
      for (const id of ids) ENV_PLAN.find((e) => e.id === id).notRunHere ? fixedNotRun(id) : results.add(id, "notRun", late);
      return null;
    }
    try {
      return await body();
    } catch (error) {
      if (error instanceof Halt) throw error;
      for (const id of ids) ENV_PLAN.find((e) => e.id === id).notRunHere ? fixedNotRun(id) : results.add(id, "fail", `not shown: room ${label}'s setup failed: ${cause(error)}`);
      return null;
    }
  }
  /** A public room with release on, the admin holding merge and deploy grants, the coder's change merged. */
  async function room(label, repoTag, taskName, files) {
    const name = `${runName} env ${label}`;
    const id = await owner.createRoom(name);
    const entry = { id, label, name, releaseOn: false, deleted: false };
    rooms.push(entry);
    run.leftBehind.push(`room ${id} (env ${label})`);
    say(`     room ${label}: ${id}`);
    await run.addPerson(owner, team, admin, "admin", id);
    await owner.addAgent(id, coder);
    await run.setUpRepository(owner, id, repoTag);
    await run.give(owner, coder, "push", id);
    await run.give(owner, admin, "merge", id);
    const task = await run.newTask({ owner, coder, reviewer: admin }, taskName, id);
    await run.changeAndMerge({ owner, coder, merger: admin }, task, files);
    // A public room always has person review on (decision 159).
    await owner.must("PUT", `${W(id)}/review-policy`, { require_person: true, policy_version: await owner.policyVersion(id) });
    const published = await publisher.publish(owner, id);
    ok(published.ok, `making room ${label} public: HTTP ${published.status} ${published.code ?? ""}`);
    entry.releaseOn = true;
    await admin.must("PUT", `${W(id)}/release-config`, { enabled: true, expected_version: 0 });
    await run.give(owner, admin, DEPLOY_GRANT.action, id);
    return { ...entry, entry, task };
  }

  async function roomE1() {
    say("\n## app env, room E1: an app with code that answers its variable");
    const ids = ["ENV-01", "ENV-06", "ENV-05a", "ENV-05b", "ENV-08"];
    const e1 = await setUp("E1", ids, () => room("E1", "env", "env-app", envAppFiles(tag)));
    if (!e1) return;
    const { id: at, task } = e1;
    const first = testValue(randomBytes(10));
    let host = null;
    let r1 = null;

    await envCase("ENV-01", [], async () => {
      const version = await setValue(at, first);
      r1 = await ask(at, task);
      say(`     release 1: ${r1}`);
      const { view } = await approve(at, r1);
      eq(view.env_version, version, "the version release 1 was asked under");
      await served(at, r1);
      host = await hostOf(at);
      const { answer, seconds } = await answering(host, first, "the app answering the first value");
      ok(sameNames(answer.names, [ENV_NAME]) && answer.others === 0, `the module's bindings are ${answer.names.join(", ") || "none"} and ${answer.others} other(s), not ${ENV_NAME} alone`);
      return `release ${r1}, asked at version ${version} (added: ${(view.env_changes?.added ?? []).join(", ") || "none"}), served; the app answered the value ${seconds} s later; bindings: ${ENV_NAME} and no other`;
    });

    await envCase("ENV-06", ["ENV-01"], async () => {
      const version = await setValue(at, testValue(randomBytes(10)));
      const seen = [];
      for (let n = 0; n < 3; n++) {
        if (n) await run.pause(3000);
        seen.push(envAnswerState(await envOn(host), first));
      }
      ok(seen.every((s) => s === "expected"), `after the change with no release, the app answered: ${seen.join(", ")} ("expected" is the old value)`);
      const live = (await envRead(at)).live;
      return `changed to version ${version} with no release; 3 reads over 6 s all answered the old value. Recorded: getAppEnv's live part names as changed: ${(live?.changes?.changed ?? []).join(", ") || "none"}`;
    });

    await envCase("ENV-05a", ["ENV-01"], async () => {
      const r2 = await ask(at, task);
      say(`     release 2: ${r2}`);
      try {
        const view = await approvalOf(at, r2);
        ok(typeof view?.env_version === "number", "release 2's approval read has no env_version");
        const version = await setValue(at, testValue(randomBytes(10)));
        const early = await owner.dash("POST", `${W(at)}/releases/${r2}/approve`, { env_version: version });
        refusedAs(early, 409, "release_env_changed", "approving with the version after the change");
        eq((await releaseOf(at, r2))?.state, "awaiting_approval", "release 2 after that refusal, which writes nothing");
        const shown = await owner.dash("POST", `${W(at)}/releases/${r2}/approve`, { env_version: view.env_version });
        eq([shown.status, shown.body?.state, shown.body?.failure_code ?? null], [200, "failed", "release_env_changed"], "approving with the version shown");
        const app = await owner.must("GET", `${W(at)}/app`);
        eq(app.release_id, r1, "the live release after release 2 ended");
        eq(envAnswerState(await envOn(host), first), "expected", "the app's answer after release 2 ended");
        return `release 2 asked at version ${view.env_version}; the set moved to ${version}; approving with ${version} was 409 release_env_changed and left it waiting; approving with ${view.env_version} ended it failed release_env_changed; release 1 still live, still answering the old value`;
      } finally {
        // Never left waiting: a waiting release of the same commit refuses the next ask (release_pending).
        if ((await releaseOf(at, r2).catch(() => null))?.state === "awaiting_approval") await owner.dash("POST", `${W(at)}/releases/${r2}/decline`, {}).catch(() => null);
      }
    });
    fixedNotRun("ENV-05b");

    await envCase("ENV-08", ["ENV-01"], async () => {
      const now = current.get(at);
      const r3 = await ask(at, task);
      say(`     release 3: ${r3}`);
      await approve(at, r3);
      await served(at, r3);
      const second = await answering(host, now, "the app answering the value of release 3");
      eq((await releaseOf(at, r1))?.state, "replaced", "release 1 once release 3 was served");
      const rollback = (await admin.must("POST", `${W(at)}/releases/${r1}/rollback`, {}, { idempotencyKey: key() })).id;
      say(`     rollback to release 1: ${rollback}`);
      const { view } = await approve(at, rollback);
      // Judged after the switch, so one run shows both the dialog's names and what the app answers.
      const named = (view.rollback_env?.changed_since ?? []).includes(ENV_NAME);
      await served(at, rollback);
      // Release 1's kept script answers the first value; one uploaded again would be given the value now.
      const back = await answering(host, first, "the app answering release 1's value after the rollback");
      ok(named, `the app answered release 1's value ${back.seconds} s after the rollback, but its approval read names as changed since: ${(view.rollback_env?.changed_since ?? []).join(", ") || "none"}, not ${ENV_NAME}`);
      return `release ${r3} (the room's 2nd upload) served and answered the new value ${second.seconds} s later; the rollback ${rollback} named ${ENV_NAME} in rollback_env.changed_since, was served, and the app answered release 1's value ${back.seconds} s later, so it switched to the kept script rather than uploading again`;
    });
  }

  async function roomE2() {
    say("\n## app env, room E2: a static site in a room with a variable, then the room deleted");
    const ids = ["ENV-09", "ENV-11a", "ENV-11b"];
    const e2 = await setUp("E2", ids, () => room("E2", "envsite", "env-site", SITE));
    if (!e2) return;
    const { id: at, task, entry } = e2;
    let host = null;

    await envCase("ENV-09", [], async () => {
      const version = await setValue(at, testValue(randomBytes(10)));
      const id = await ask(at, task);
      say(`     static release: ${id}`);
      const { view } = await approve(at, id);
      // A merged commit's kind is known only once its files are read, so its approval read says null (the contract's
      // env_static); never false, which would claim code. The dialog's words for this were checked in the web app on
      // 2026-12-26 (docs/app-env-staging-report.md, ENV-09), and true on a rollback to a static release.
      ok(view.env_static !== false, "the static release's approval read says it carries code (env_static false)");
      await served(at, id);
      host = await hostOf(at);
      await run.markerNamed(host, id, task.mergeSha, "the static release's marker");
      const app = await owner.must("GET", `${W(at)}/app`);
      eq([app.live, app.release_id === id, app.kind, app.store?.exists], [true, true, "static", false], "getRoomApp's record of the static release");
      const live = (await envRead(at)).live;
      ok(live?.static === true && noChanges(live.changes), `getAppEnv's live part: static ${live?.static}, changes ${JSON.stringify(live?.changes ?? null)}`);
      const probe = await hostAsk(`https://${host}/api/env`);
      ok(envAnswer(probe.body, tag) === null, "a module answered /api/env on the static site's host");
      return `asked at version ${version} (approval read env_static ${view.env_static}), served; recorded static with no store; getAppEnv's live part static, given nothing; /api/env answered ${probe.status}, no module`;
    });

    await envCase("ENV-11a", [], async () => {
      const deleted = await owner.dash("POST", `${W(at)}/delete`, { policy_version: await owner.policyVersion(at), confirm_name: entry.name });
      const read = await owner.dash("GET", W(at));
      if (deleted.ok || (read.status === 404 && read.code === "workspace_not_found")) {
        // The delete unpublished the app and ended every place and grant in it: clean-up has nothing left to ask there,
        // even if the answer's body below isn't as expected.
        Object.assign(entry, { deleted: true, releaseOn: false });
        publisher.published.delete(at);
        for (const [grant, { room: where }] of [...run.grants]) if (where === at) run.grants.delete(grant);
      }
      ok(deleted.ok && deleted.body?.status === "deleted", `deleting room E2: HTTP ${deleted.status} ${deleted.code ?? ""}`);
      refusedAs(read, 404, "workspace_not_found", "the room once deleted");
      refusedAs(await owner.dash("GET", `${W(at)}/app-env`), 404, "workspace_not_found", "the room's variables once deleted");
      const down = host ? await run.hostDown(host, "the deleted room's host answering not found") : null;
      return `deleted; the room and its variables answer 404 workspace_not_found${down === null ? "; its host wasn't known, since ENV-09 didn't serve" : `; its host answered not found ${down} s after`}`;
    });
    fixedNotRun("ENV-11b");
  }

  return {
    async run() {
      await roomE1();
      await roomE2();
    },
    /** Release switched off in each room not deleted. The run's publisher then makes them private, and its grants are taken back. */
    async cleanUp() {
      const said = [];
      for (const entry of rooms) {
        if (entry.deleted) {
          said.push(`room ${entry.id} (env ${entry.label}) was deleted`);
          continue;
        }
        if (!entry.releaseOn) continue;
        const config = await owner.dash("GET", `${W(entry.id)}/release-config`).catch(() => null);
        const off = config?.ok && config.body?.enabled ? await owner.dash("PUT", `${W(entry.id)}/release-config`, { enabled: false, expected_version: config.body.version }).catch(() => null) : config;
        if (off?.ok && off.body?.enabled === false) entry.releaseOn = false;
        said.push(!entry.releaseOn ? `release is off in room ${entry.id} (env ${entry.label}), so its app is unpublished` : `release could NOT be switched off in room ${entry.id} (env ${entry.label}): its owner switches it off`);
      }
      return said;
    },
  };
}
